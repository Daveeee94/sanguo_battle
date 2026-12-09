/**
 * 启动器（T-33 / T-34 / T-36）——挂在这个场景的 Canvas 节点上
 *
 * 它是 Cocos 世界与引擎无关层之间**唯一**的焊点：
 *   FlowController / BattleSession   ← 不 import 'cc'，可单测
 *   ports（HTTP / 会话 / 业务接口）    ← 只 import 鸭子类型
 *   InputAdapter / screens           ← 只在这里被接起来
 *
 * 渲染策略是「整页重建」而不是「页面缓存后显隐」：
 * Demo 的页面没有滚动位置、没有输入框草稿，重建的代价只有几十个节点；
 * 而缓存一套页面显隐逻辑，换来的是「返回后弹窗还开着」这类 bug。
 *
 * 战斗页是唯一需要保留瞬时状态的地方（旧版这里写着「等有了再改成显隐」）——
 * 现在改成：**状态放在 BattleSession 里，渲染仍然整页重建**。
 * 这样既没有「重建丢状态」的问题，也不用维护两套渲染路径。
 */
import { _decorator, Component, Node, UITransform } from 'cc';

import { BattleSession, type BattleSnapshot, type Intent } from '../battle/battle-session';
import { FlowController } from '../flow/flow-controller';
import type { PageId } from '../flow/page-stack';
import { InputAdapter } from '../input/input-adapter';
import { ApiError } from '../ports/api-error';
import { newClientId } from '../ports/id';
import { createPorts, type Ports } from '../ports/index';
import { buildBattlePendingScreen, buildBattleScreen } from '../view/battle-screen';
import {
  buildBootScreen,
  buildCodexScreen,
  buildMainCityScreen,
  type ArmyStatus,
  type BootStatus,
  type ScreenHandlers,
} from '../view/screens';
import { PALETTE, uiLabel, uiNode } from '../view/ui-kit';

const { ccclass } = _decorator;

/** Demo 只打第一章第一关；关卡选择是地图界面（T-35）的活 */
const DEMO_STAGE_ID = 'ch1_01';
const FORMATION_INDEX = 0;
const SQUAD_SIZE = 6;
/**
 * 未结束的战斗 id。
 *
 * 存在本地而不是内存里，是为了「刷一下页面还能回战场」：
 * 战斗一旦开打，军令已经扣了，客户端却回不去的话，玩家就得到一场
 * **僵尸战斗**——服务端那场还活着，他永远打不完，也再也进不去。
 */
const KEY_PENDING_BATTLE = 'pendingBattleId';

@ccclass('Bootstrap')
export class Bootstrap extends Component {
  private flow: FlowController | null = null;
  private adapter: InputAdapter | null = null;
  private ports: Ports | null = null;
  private content: Node | null = null;
  private unsubscribe: (() => void) | null = null;

  private boot: BootStatus = { phase: 'connecting', label: '正在连接服务端…' };
  /** 主城摘要缓存：切页面不该触发第二次 bootstrap 请求 */
  private cityDetail: string | null = null;
  private contentVersion = '';

  private army: ArmyStatus = { ready: false, label: '尚未招募武将', busy: false };
  private formationVersion = 0;

  private session: BattleSession | null = null;
  private battlePending: string | null = null;
  /**
   * 开战幂等键。**双击时两次请求必须用同一个键**，服务端才会合并成一场战斗；
   * 每次点击各生成一个键，「双击 = 扣两次军令」的经典 bug 就回来了。
   */
  private sortieKey: string | null = null;

  start(): void {
    this.flow = new FlowController('boot');
    this.adapter = new InputAdapter(this.flow.input);
    this.adapter.attach();
    this.ports = createPorts();

    // 所有页面都挂在这个容器下：切页时只毁它，不会误伤 Canvas 自带的 Camera
    this.content = uiNode('Content');
    const canvasTransform = this.node.getComponent(UITransform);
    if (canvasTransform) {
      this.content.getComponent(UITransform)?.setContentSize(canvasTransform.width, canvasTransform.height);
    }
    this.node.addChild(this.content);

    this.unsubscribe = this.flow.onChange((change) => {
      // rejected 表示这次操作被规则挡住（比如在主城按 ESC），界面没有任何变化，
      // 不重建。重建会闪一下，玩家会以为「点了但没反应」是卡了。
      if (change.kind === 'rejected') {
        console.log(`[flow] ${change.action} 被拒：${change.reason}`);
        return;
      }
      this.render();
    });

    this.render();
    void this.connect();
  }

  onDestroy(): void {
    this.unsubscribe?.();
    this.adapter?.detach();
    this.flow?.dispose();
    this.flow = null;
    this.adapter = null;
    this.ports = null;
    this.session = null;
  }

  // ---------------------------------------------------------------- 连接

  /**
   * 连接流程：游客会话 → 主城摘要 → 队伍状态。
   *
   * 三步都成功才算 ready。少第三步的表现是：主城显示「已连接」，
   * 但「出征」按钮点下去才报「编队未就绪」——那时玩家已经在另一个页面了。
   */
  private async connect(): Promise<void> {
    const ports = this.ports;
    if (!ports) return;

    this.boot = { phase: 'connecting', label: '正在连接服务端…' };
    this.render();

    try {
      const session = await ports.session.ensure();
      const boot = await ports.api.bootstrap();
      this.contentVersion = boot.contentVersion;
      this.cityDetail = `玩家 ${boot.player.nickname} Lv.${boot.player.level} · ${boot.contentVersion}`;
      this.boot = { phase: 'ready', label: '已连接', detail: this.cityDetail };
      // traceId 一定进日志：验收要的就是这一行
      console.info(`[boot] 会话就绪 trace=${session.traceId} player=${session.playerId}`);

      // 队伍状态读失败不该把「已连接」也否掉：主城仍然能进，
      // 只是「出征」按钮会一直不可用，并给出原因。
      await this.refreshArmy().catch((e: unknown) => {
        this.army = { ready: false, busy: false, label: `队伍状态读取失败：${String(e)}` };
      });

      await this.resumePendingBattle();
    } catch (e) {
      const error = e instanceof ApiError ? e : null;
      this.boot = {
        phase: 'error',
        label: `连接失败：${error?.code ?? '未知错误'}`,
        // 不显示 message 原文（docs/05 §4），只显示 code + traceId
        detail: error ? `trace ${error.traceId}` : String(e),
      };
      console.error(`[boot] 连接失败 ${error?.toString() ?? String(e)}`);
    }

    this.render();
  }

  /** 读编队与武将，决定主城给「整军」还是「出征」 */  private async refreshArmy(): Promise<void> {
    const ports = this.ports;
    if (!ports) return;
    const [heroes, formation] = await Promise.all([ports.api.heroes(), ports.api.formation(FORMATION_INDEX)]);
    this.formationVersion = formation.version;

    const filled = formation.slots.filter((s) => s !== null).length;
    this.army = {
      ready: filled >= SQUAD_SIZE,
      busy: false,
      label:
        filled >= SQUAD_SIZE
          ? `已上阵 ${filled} 人 · 可出征`
          : heroes.total === 0
            ? '尚无武将：先整军（十连招募）'
            : `上阵 ${filled}/${SQUAD_SIZE} 人：先整军补齐`,
      ...(heroes.total > 0 && filled < SQUAD_SIZE ? { detail: `名下武将 ${heroes.total} 名` } : {}),
    };
  }

  // ---------------------------------------------------------------- 断线恢复

  /**
   * 有未打完的战斗就回到战场。
   *
   * 为什么必须有：战斗一开打军令就扣了，玩家刷新页面/换设备回来如果只能回主城，
   * 那场战斗就永远打不完——服务端一直 active，客户端却再也进不去。
   * 这里用 `GET /v1/battles/{id}`（T-28 就做好了，之前一直是死代码）把它接上。
   *
   * 已结束的战斗要清掉本地键：否则每次启动都会白跑一次请求。
   */
  private async resumePendingBattle(): Promise<void> {
    const ports = this.ports;
    if (!ports) return;

    const battleId = ports.store.get(KEY_PENDING_BATTLE);
    if (!battleId) return;

    try {
      const res = await ports.api.resumeBattle(battleId, 0);
      if (res.status !== 'active') {
        ports.store.remove(KEY_PENDING_BATTLE);
        return;
      }
      this.session = new BattleSession({ newCommandId: () => newClientId('cmd') });
      this.session.applyResume(res);
      this.flow?.toRoot('battle');
      console.info(`[battle] 恢复未完成的战斗 ${battleId} v${res.version}`);
    } catch (e) {
      // 战斗不存在/已过期：清掉键，让玩家正常出征，不要卡在错误上
      ports.store.remove(KEY_PENDING_BATTLE);
      console.warn(`[battle] 恢复失败，已清理本地记录：${String(e)}`);
    }
  }

  // ---------------------------------------------------------------- 主城动作

  /**
   * 整军：不够 6 人就十连招募，然后把最强 6 人填进编队。
   *
   * 为什么招募必须由玩家点：这会花掉 10 张招贤令。把「顺带补数据」做成
   * 隐式副作用，等于替玩家花钱——而被花掉的是稀缺资源。
   */
  private async prepareArmy(): Promise<void> {
    const ports = this.ports;
    if (!ports || this.army.busy) return;

    this.army = { ...this.army, busy: true, label: '正在整军…' };
    this.render();

    try {
      let recruited = 0;
      /**
       * 十连只出**不同**武将，重复的转成将魂；实测 10 抽只能凑到 5 人。
       * 所以抽到凑够 6 人为止，上限 5 轮（50 抽）防止死循环。
       * 演示模式下服务端会把招贤令补到 999 张（ADR-033），够用。
       */
      for (let round = 0; round < 5; round++) {
        const owned = await ports.api.heroes();
        if (owned.total >= SQUAD_SIZE) break;
        const result = await ports.api.recruit(10);
        recruited += result.results.length;
        if (result.results.length === 0) break;
      }

      const after = await ports.api.heroes();
      const formation = await ports.api.formation(FORMATION_INDEX);

      // 保留已有上阵者，空位按战力从高到低补
      const slots = [...formation.slots];
      const placed = new Set(slots.filter((s): s is string => s !== null));
      const bench = after.items
        .filter((h) => !placed.has(h.heroInstanceId))
        .sort((a, b) => b.power - a.power);

      for (let i = 0; i < slots.length && bench.length > 0; i++) {
        if (slots[i] === null) slots[i] = bench.shift()!.heroInstanceId;
      }

      const saved = await ports.api.saveFormation(FORMATION_INDEX, {
        slots,
        leaderHeroId: slots.find((s): s is string => s !== null) ?? null,
        version: formation.version,
      });
      this.formationVersion = saved.version;

      await this.refreshArmy();
      this.army = {
        ...this.army,
        detail: recruited > 0 ? `招募 ${recruited} 名武将，已按战力上阵` : '已按战力重新上阵',
      };
      console.info(`[army] 整军完成 招募=${recruited} 上阵=${slots.filter(Boolean).length}`);
    } catch (e) {
      const error = e instanceof ApiError ? e : null;
      // 先把真实队伍状态读回来，否则界面会一直停在「正在整军…」——
      // 玩家看到的是「点了没反应」，实际上是失败了但没人告诉他。
      await this.refreshArmy().catch(() => undefined);
      this.army = {
        ...this.army,
        busy: false,
        detail: `整军失败：${error?.code ?? String(e)}${error ? ` (trace ${error.traceId})` : ''}`,
      };
      console.error(`[army] 整军失败 ${error?.toString() ?? String(e)}`);
    }

    this.render();
  }

  /** 出征：开战 → 进战斗页 */
  private async sortie(): Promise<void> {
    const ports = this.ports;
    if (!ports || !this.army.ready || this.army.busy) return;

    // 幂等键在跳转前就定下来：双击时第二次点击会复用同一个键
    this.sortieKey ??= newClientId('start');
    this.battlePending = '正在点兵…';
    this.flow?.goto('battle');
    this.render();

    try {
      const res = await ports.api.startBattle(
        DEMO_STAGE_ID,
        {
          formationIndex: FORMATION_INDEX,
          formationVersion: this.formationVersion,
          configVersion: this.contentVersion,
        },
        this.sortieKey,
      );
      this.session = new BattleSession({ newCommandId: () => newClientId('cmd') });
      this.session.start(res);
      // 落本地：刷新页面也能回到这场仗，而不是把它变成僵尸战斗
      ports.store.set(KEY_PENDING_BATTLE, res.battleId);
      this.battlePending = null;
      // 成功之后才清键：失败时保留，重试才能命中同一场
      this.sortieKey = null;
      console.info(`[battle] 开战 ${res.battleId} v${res.version} 消耗军令 ${res.staminaCost}`);
    } catch (e) {
      const error = e instanceof ApiError ? e : null;
      this.battlePending = null;
      this.session = null;
      // 战斗页不可返回，所以开战失败必须自己退回主城，否则玩家被锁在一个空页面
      this.flow?.toRoot('main_city');
      this.army = {
        ...this.army,
        detail: `开战失败：${error?.code ?? String(e)}${error ? ` (trace ${error.traceId})` : ''}`,
      };
      console.error(`[battle] 开战失败 ${error?.toString() ?? String(e)}`);
      // 可能是编队/关卡状态变了，重新读一次再让人点
      await this.refreshArmy().catch(() => undefined);
    }

    this.render();
  }

  // ---------------------------------------------------------------- 战斗动作

  /**
   * 提交一步。
   *
   * 顺序不能换：`beginSubmit()` 必须在发请求之前锁面板，
   * 否则连点两下会同时发出两条指令，第二条必然 STALE_VERSION——
   * 而玩家看到的只是「有一半操作没生效」。
   */
  private async act(intent: Intent): Promise<void> {
    const ports = this.ports;
    const battle = this.session;
    if (!ports || !battle) return;
    if (!battle.beginSubmit()) return;

    this.render();

    try {
      const command = battle.buildCommand(intent);
      const res = await ports.api.submitCommand(battle.id, command);
      battle.applyCommand(res);
      if (res.finished) await this.fetchSettlement();
    } catch (e) {
      const error = e instanceof ApiError ? e : null;
      battle.failSubmit(error?.code ?? String(e), { staleVersion: error?.code === 'STALE_VERSION' });
      console.error(`[battle] 指令失败 ${error?.toString() ?? String(e)}`);
    }

    this.render();
  }

  /**
   * 打完以后补取结算。
   *
   * 提交响应只有 `finished`，没有结算数据——服务端在提交之后再落结算表。
   * 少这一步的表现是「打完了但界面停在最后一步」。
   */
  private async fetchSettlement(): Promise<void> {
    const ports = this.ports;
    const battle = this.session;
    if (!ports || !battle) return;
    try {
      const res = await ports.api.resumeBattle(battle.id, battle.nextSeqForResume);
      battle.applyResume(res);
    } catch (e) {
      console.error(`[battle] 结算补取失败 ${String(e)}`);
    }
  }

  /** 版本落后后的重新同步：拿服务端最新状态覆盖本地 */
  private async resync(): Promise<void> {
    const ports = this.ports;
    const battle = this.session;
    if (!ports || !battle) return;
    try {
      const res = await ports.api.resumeBattle(battle.id, battle.nextSeqForResume);
      battle.applyResume(res);
    } catch (e) {
      const error = e instanceof ApiError ? e : null;
      battle.failSubmit(`同步失败：${error?.code ?? String(e)}`);
    }
    this.render();
  }

  /** 结算后回主城：清栈，避免返回键回到一场已经结束的战斗 */
  private leaveBattle(): void {
    this.session = null;
    this.battlePending = null;
    this.ports?.store.remove(KEY_PENDING_BATTLE);
    this.flow?.toRoot('main_city');
    void this.refreshArmy()
      .then(() => this.render())
      .catch(() => undefined);
    this.render();
  }

  // ---------------------------------------------------------------- 渲染

  private handlers(): ScreenHandlers {
    const flow = this.flow!;
    return {
      onEnterCity: () => {
        // 未连接时不给跳：进了主城也是空壳，只会让人以为「数据加载不出来」
        if (this.boot.phase !== 'ready') return;
        flow.toRoot('main_city');
      },
      onOpenCodex: () => flow.goto('codex'),
      onBackToCity: () => flow.back(),
      onRetryConnect: () => void this.connect(),
      onPrepareArmy: () => void this.prepareArmy(),
      onSortie: () => void this.sortie(),
    };
  }

  private render(): void {
    const flow = this.flow;
    const content = this.content;
    if (!flow || !content) return;

    content.destroyAllChildren();

    const handlers = this.handlers();
    const page = flow.current;
    switch (page) {
      case 'boot':
        buildBootScreen(content, handlers, this.boot);
        break;
      case 'main_city':
        buildMainCityScreen(
          content,
          handlers,
          {
            phase: this.boot.phase,
            label: this.boot.label,
            ...(this.cityDetail ? { detail: this.cityDetail } : {}),
          },
          this.army,
        );
        break;
      case 'battle': {
        const snapshot: BattleSnapshot | null = this.session?.snapshot() ?? null;
        if (snapshot) {
          buildBattleScreen(content, snapshot, {
            onAction: (intent) => void this.act(intent),
            onLeave: () => this.leaveBattle(),
            onResync: () => void this.resync(),
          });
        } else {
          buildBattlePendingScreen(content, this.battlePending ?? '正在准备战斗…', '首次进入需加载配置与对手阵容');
        }
        break;
      }
      case 'codex':
        buildCodexScreen(content, handlers);
        break;
      default:
        this.renderPlaceholder(content, page);
        break;
    }

    console.log(`[flow] 当前页面：${page}，栈深 ${flow.pages.depth}`);
  }

  /** 还没做的页面：明确画出来，而不是给一块白屏让人猜 */
  private renderPlaceholder(content: Node, page: PageId): void {
    const placeholder = uiNode(`Page:${page}`, 800, 120);
    const label = uiLabel(`${page} 界面尚未实现（T-35 补）`, {
      fontSize: 26,
      color: PALETTE.dim,
      width: 760,
    });
    placeholder.addChild(label);
    content.addChild(placeholder);
  }
}
