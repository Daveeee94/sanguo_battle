/**
 * 战斗会话（T-36）—— 引擎无关的战斗状态机
 *
 * 为什么它不 import 'cc'：和 page-stack 同一个理由。这里装的是**战斗界面必须遵守的规则**，
 * 而不是绘制：
 *
 *   1. 什么时候允许提交指令（必须是我方回合、战斗进行中、且没有请求在飞）
 *   2. 一条指令的 `expectedVersion` 与 `actorSlot` 从哪来（只能取当前状态，不能取点击时那一刻）
 *   3. 事件日志怎么截断、怎么去重
 *   4. 打完以后进入「等结算」，而不是直接显示胜负——结算要靠 `resume` 补取
 *
 * 这四条都是「不写出来就会在两局之后咬人」的东西，所以放在能单测的一侧。
 * 界面层只做一件事：把 `snapshot()` 画出来，把点击转成 `Intent`。
 */
import type {
  BattleCommandRequest,
  BattleCommandResponse,
  BattleEvent,
  BattleLegalAction,
  BattleResumeResponse,
  BattleSettlementView,
  BattleStartResponse,
  BattleView,
} from '../ports/types';

/**
 * - `my_turn`：轮到我方，可以点指令
 * - `busy`：请求在飞，面板要锁（否则双击会把版本推乱）
 * - `finished`：我方已经不能再操作，但结算还没拿到
 * - `settled`：结算到手，可以显示结果页
 */
export type BattlePhase = 'my_turn' | 'busy' | 'finished' | 'settled';

export interface BattleSnapshot {
  battleId: string;
  version: number;
  view: BattleView;
  /** 事件日志，最近的在最后；已按 seq 去重并截断 */
  log: BattleEvent[];
  phase: BattlePhase;
  settlement: BattleSettlementView | null;
  /** 最近一次失败的一句话原因；成功后清空 */
  error: string | null;
  /** 版本落后过：界面据此提示「正在同步」而不是「你没反应」 */
  needsResync: boolean;
}

/** 玩家意图。刻意不含 targetSlots：目标由服务端按作用域解析（ADR-025 的实现口径） */
export type Intent =
  | { kind: 'attack' }
  | { kind: 'defend' }
  | { kind: 'skill'; skillId: string; awaken?: boolean }
  | { kind: 'swap'; slot: number };

export interface BattleSessionDeps {
  newCommandId: () => string;
  /** 日志上限，默认 200 行——再多也没人会往上翻 */
  logLimit?: number;
}

const DEFAULT_LOG_LIMIT = 200;

export class BattleSession {
  private battleId = '';
  private version = 0;
  private view: BattleView | null = null;
  private log: BattleEvent[] = [];
  private phase: BattlePhase = 'finished';
  private settlement: BattleSettlementView | null = null;
  private error: string | null = null;
  private needsResync = false;
  private lastSeq = 0;
  /**
   * 「请求在飞」用独立布尔，不用 phase 兼职。
   * 兼职过的版本有个致命 bug：`recomputePhase` 一看到 phase === 'busy' 就提前返回，
   * 于是响应回来时无法离开 busy —— 面板永久锁死。这个 bug 在联调脚本里一步就现形。
   */
  private busy = false;

  private readonly deps: BattleSessionDeps;
  private readonly logLimit: number;

  constructor(deps: BattleSessionDeps) {
    this.deps = deps;
    this.logLimit = deps.logLimit ?? DEFAULT_LOG_LIMIT;
  }

  // ---------------------------------------------------------------- 入

  start(res: BattleStartResponse): void {
    this.battleId = res.battleId;
    this.version = res.version;
    this.settlement = null;
    this.error = null;
    this.needsResync = false;
    this.busy = false;
    this.log = [];
    this.pushEvents(res.events);
    this.setView(res.view);
  }

  applyCommand(res: BattleCommandResponse): void {
    this.version = res.version;
    this.error = null;
    this.busy = false;
    this.pushEvents(res.events);
    this.setView(res.view);
  }

  /**
   * 结算与断线恢复共用。
   *
   * `lastEventSeq` 只在断线恢复时有用：服务端只补 `seq > lastEventSeq` 的事件，
   * 不然整场几百条事件会重发一遍，日志里会出现一堆重复行。
   */
  applyResume(res: BattleResumeResponse): void {
    this.battleId = res.battleId;
    this.version = res.version;
    this.needsResync = false;
    this.busy = false;
    this.pushEvents(res.events);
    if (res.settlement) {
      this.settlement = res.settlement;
    }
    this.setView(res.view);
  }

  /** 提交前调用：返回 false 表示这一下不该发（已有一笔在飞） */
  beginSubmit(): boolean {
    if (this.busy) return false;
    if (!this.canAct()) return false;
    this.busy = true;
    this.error = null;
    this.recomputePhase();
    return true;
  }

  /**
   * 提交失败：**必须把 phase 放回来**。
   * 忘了这一步的表现是「网络抖一次，指令面板从此点不动」——
   * 而玩家会以为是自己网络断了，反复重进战斗。
   */
  failSubmit(message: string, options: { staleVersion?: boolean } = {}): void {
    this.error = message;
    if (options.staleVersion) {
      // 版本已经错了，继续按本地状态发只会再被拒一次
      this.needsResync = true;
    }
    this.busy = false;
    this.recomputePhase();
  }

  /** 断线重连时先读一次，避免拿旧版本号硬发 */
  get nextSeqForResume(): number {
    return this.lastSeq;
  }

  // ---------------------------------------------------------------- 出

  get id(): string {
    return this.battleId;
  }

  /** 当前是否允许玩家操作 */
  canAct(): boolean {
    const view = this.view;
    if (!view) return false;
    if (view.status !== 'active') return false;
    return view.nextActor?.side === 'ally';
  }

  /** 界面要渲染的指令列表（服务端算好的，原样透出） */
  legalActions(): BattleLegalAction[] {
    return this.view?.legalActions ?? [];
  }

  /**
   * 把意图翻译成请求。
   *
   * 两个字段的取值是这段代码的全部意义：
   *   - `expectedVersion` 取**当前**版本，不是点击时的版本。敌方回合由服务端走完后
   *     版本会变，用旧版本号发过去必被 STALE_VERSION 拒。
   *   - `actorSlot` 取**当前行动者**，不是「玩家点技能时选的那个人」。
   *     两者在正常流程里相同，但只要中间夹了一次同步，旧值就会指向错误的人。
   *
   * 不传 `targetSlots`：目标由服务端按作用域解析，客户端传了也只是被核对，
   * 传错反而整条被拒（ADR-025 的实现口径）。
   */
  buildCommand(intent: Intent): BattleCommandRequest {
    const view = this.view;
    if (!view || !this.canAct()) throw new Error('现在不是你方行动');
    const actor = view.nextActor!;

    const base = {
      commandId: this.deps.newCommandId(),
      expectedVersion: this.version,
      actorSlot: actor.slot,
    };

    switch (intent.kind) {
      case 'attack':
        return { ...base, action: 'attack' };
      case 'defend':
        return { ...base, action: 'defend' };
      case 'skill':
        return {
          ...base,
          action: intent.awaken ? 'awaken' : 'skill',
          skillId: intent.skillId,
        };
      case 'swap': {
        const swap = view.legalActions.find((a) => a.action === 'swap');
        if (!swap || !swap.targetSlots.includes(intent.slot)) {
          throw new Error(`换将目标 ${intent.slot} 不可用`);
        }
        return { ...base, action: 'swap', swapSlot: intent.slot };
      }
    }
  }

  snapshot(): BattleSnapshot {
    return {
      battleId: this.battleId,
      version: this.version,
      // 没有 view 时不造一个假的：调用方必须先 start/resume 再渲染
      view: this.view as BattleView,
      log: [...this.log],
      phase: this.phase,
      settlement: this.settlement,
      error: this.error,
      needsResync: this.needsResync,
    };
  }

  // ---------------------------------------------------------------- 内部

  private setView(view: BattleView): void {
    this.view = view;
    this.recomputePhase();
  }

  private recomputePhase(): void {
    // 顺序有意义：结算最优先（拿到就是终局），其次是在飞（锁面板），最后才是能否行动
    if (this.settlement) {
      this.phase = 'settled';
      return;
    }
    if (this.busy) {
      this.phase = 'busy';
      return;
    }
    if (!this.view || this.view.status !== 'active') {
      // 打完了但结算还没到：界面显示「结算中」，不能显示胜负
      this.phase = 'finished';
      return;
    }
    this.phase = this.canAct() ? 'my_turn' : 'finished';
  }

  /**
   * 事件入日志：按 seq 去重 + 截尾。
   *
   * 去重是必须的：断线恢复时客户端可能已经播过前面几条，
   * 服务端按 `lastEventSeq` 补发，一旦客户端记的 seq 有偏差就会重叠。
   * 重复行在战斗日志里特别刺眼（同一刀砍两次）。
   */
  private pushEvents(events: BattleEvent[]): void {
    for (const e of events) {
      if (e.seq <= this.lastSeq) continue;
      this.log.push(e);
      this.lastSeq = e.seq;
    }
    if (this.log.length > this.logLimit) {
      this.log = this.log.slice(this.log.length - this.logLimit);
    }
  }
}
