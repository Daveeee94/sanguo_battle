/**
 * 战斗接口（T-28）
 *
 * 契约见 docs/05 §3.2–3.3。四件事：
 *   开战 → 提交指令 → 断线恢复 → 回放
 *
 * 三条不许妥协的：
 *   1. **服务端权威**（HR-04）：种子只在服务端生成，永不下发；客户端只能收到已授权的事件。
 *   2. **CAS**：每条指令带 expectedVersion，落后就是 STALE_VERSION，不做「尽力合并」——
 *      战斗是有序状态机，合并等于允许玩家改写历史。
 *   3. **幂等**：开战按 Idempotency-Key，指令按 (battleId, commandId)。
 *      没有幂等，一次网络重试就能让玩家白扣军令或白打一拳。
 *
 * 状态存放分两列而非一列：`init_snapshot` 存不变的快照（属性和技能定义），
 * `state` 存会变的部分。合在一起存会让每场战斗多背一份技能表，
 * 而技能表是配置里最大的对象。
 */

import { randomBytes } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';

import type {
  BattleCommandRequest,
  BattleCommandResponse,
  BattleEvent as ContractEvent,
  BattleLegalAction,
  BattleResumeResponse,
  BattleStartRequest,
  BattleStartResponse,
  BattleSettlementView,
  BattleUnitView,
  BattleView,
} from '@sanguo/contracts';
import type { ConfigStore } from '@sanguo/config-schema';
import {
  autoCommand,
  hashSeed,
  initBattle,
  listLegalActions,
  nextActor,
  replay as replayBattle,
  stateHash,
  step,
} from '@sanguo/battle-core';
import type { BattleCommand, BattleInit, BattleState, BattleEvent } from '@sanguo/battle-core';

import { AppError } from '../../common/app-error';
import { ulid } from '../../common/ulid';
import { CONFIG_STORE } from '../../config/config.tokens';
import { PRISMA } from '../../prisma/prisma.module';
import type { FormationService } from '../formation/formation.service';
import { FORMATION_SERVICE } from '../formation/formation.tokens';
import type { StageService } from '../stage/stage.service';
import { STAGE_SERVICE } from '../stage/stage.tokens';
import type { WalletService } from '../wallet/wallet.service';
import { WALLET_SERVICE } from '../account/account.tokens';
import { buildCounterMatrix, collectStatusDefs, skillRowsOf, skillsOf, toCombatant } from './snapshot';

/** 落库的 state 不含 init（init 单独存 init_snapshot，避免重复背技能表） */
type StoredState = Omit<BattleState, 'init'>;

const RULES_VERSION = 'rules-1';
const CORE_BUILD = '0.1.0';

/**
 * 单次提交最多替敌方走多少步。
 *
 * 正常一场 6v6 全部行动约 300 步，单次提交最多跨「敌方一整轮的连续行动」
 * （6 人 + 补位 + 可能的插入），240 是远远够用的护栏。
 * 设护栏的理由不是性能，是防止 AI 与规则不一致时把请求拖死。
 */
const MAX_AI_STEPS = 240;

@Injectable()
export class BattleService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(CONFIG_STORE) private readonly config: ConfigStore,
    @Inject(FORMATION_SERVICE) private readonly formation: FormationService,
    @Inject(STAGE_SERVICE) private readonly stages: StageService,
    @Inject(WALLET_SERVICE) private readonly wallet: WalletService,
  ) {}

  // ---------------------------------------------------------------- 开战

  async start(
    playerId: string,
    stageId: string,
    body: BattleStartRequest,
    idempotencyKey: string | undefined,
  ): Promise<BattleStartResponse> {
    if (!idempotencyKey) throw new AppError('BAD_REQUEST', '缺少 Idempotency-Key');
    if (body.configVersion !== this.config.version) {
      throw new AppError('CONFIG_CHANGED', `配置已更新到 ${this.config.version}，请刷新后重试`);
    }

    // 幂等优先：同键直接返回已有战斗，不扣费、不新建
    const existing = await this.prisma.battleSession.findFirst({
      where: { playerId, idempotencyKey },
    });
    if (existing) return this.toStartResponse(existing as never, 0, []);

    const stage = this.config.stage(stageId);
    await this.stages.assertUnlocked(playerId, stageId);

    const { slots } = await this.formation.assertBattleReady(playerId, body.formationIndex);
    const heroes = await this.prisma.playerHero.findMany({ where: { id: { in: slots } } });
    if (heroes.length !== slots.length) {
      throw new AppError('ILLEGAL_ACTION', '编队中有武将已不在名下，请重新编队');
    }

    const bonus = await this.formation.computeBonus(playerId, slots);
    const troopBp = bonus.factionBonus.troopPct * 100;

    const init = this.buildInit({
      battleId: ulid(),
      stageId,
      mode: 'story',
      troopBp,
      ally: slots.map((instanceId) => {
        const row = heroes.find((h) => h.id === instanceId)!;
        return {
          instanceId,
          template: this.config.hero(row.heroTemplateId),
          level: row.level,
          star: row.star,
          awaken: row.awaken,
        };
      }),
      enemyWave: stage.waves[0]?.enemies ?? [],
    });

    const state = initBattle(init);

    // 军令扣费：txnId 与幂等键绑定，重复请求由 uq_ledger_txn 拦住
    const cost = stage.staminaCost;
    const charge = await this.wallet.debit(playerId, 'stamina', cost, `battle_start:${idempotencyKey}`, 'battle_cost');

    const startEvent: BattleEvent = { seq: 1, phase: 'battle_start', text: '两军对圆' };
    state.eventSeq = 1;

    const created = await this.prisma.battleSession.create({
      data: {
        id: init.battleId,
        playerId,
        stageId,
        mode: 'story',
        status: 'active',
        version: 0,
        state: this.serializeState(state) as never,
        stateHash: stateHash(state),
        initSnapshot: init as never,
        rulesVersion: RULES_VERSION,
        coreBuild: CORE_BUILD,
        seed: init.seed,
        rngCursor: 0,
        lastEventSeq: 1,
        idempotencyKey,
      },
    });

    const staminaBalance = charge.find((c) => c.assetId === 'stamina')?.balance ?? 0;
    return {
      battleId: created.id,
      version: 0,
      status: 'active',
      mode: 'story',
      staminaCost: cost,
      staminaBalance,
      events: [toContractEvent(startEvent)],
      view: this.toView(state),
    } as BattleStartResponse;
  }

  // ---------------------------------------------------------------- 指令

  async submit(playerId: string, battleId: string, cmd: BattleCommandRequest): Promise<BattleCommandResponse> {
    const session = await this.loadSession(playerId, battleId);

    // 幂等：同 (battleId, commandId) 直接回放上次结果，不重复推进
    const dupe = await this.prisma.battleCommand.findUnique({
      where: { battleId_commandId: { battleId, commandId: cmd.commandId } },
    });
    if (dupe) return dupe.resultEvents as unknown as BattleCommandResponse;

    if (session.status !== 'active') throw new AppError('ILLEGAL_ACTION', '战斗已结束');

    const state = this.rehydrate(session);
    const playerCmd: BattleCommand = {
      commandId: cmd.commandId,
      expectedVersion: cmd.expectedVersion,
      actorSlot: cmd.actorSlot,
      action: cmd.action,
      skillId: cmd.skillId,
      targetSlots: cmd.targetSlots,
      swapSlot: cmd.swapSlot,
    };
    const result = step(state, playerCmd);

    if (!result.ok) {
      if (result.reason === 'version_mismatch') {
        throw new AppError('STALE_VERSION', '指令版本落后，请以最新状态重下', { version: state.version });
      }
      if (result.reason === 'battle_over') throw new AppError('ILLEGAL_ACTION', '战斗已结束');
      throw new AppError('ILLEGAL_ACTION', this.explain(result.reason));
    }

    // ---- 玩家这一步 + 服务端替敌方连续走的回合 ----
    //
    // 为什么要服务端走：`step` 每次只推进一步。人类玩家只该操作我方，
    // 如果敌方也由客户端算（并提交指令），等于把 AI 复制一份到前端——
    // 逻辑会漂移，而且玩家可以伪造敌方操作（比如让敌人一直防御）。
    const applied: { cmd: BattleCommand; events: BattleEvent[] }[] = [{ cmd: playerCmd, events: result.events }];
    let cursor = result.state;
    let guard = 0;

    while (cursor.status === 'active' && guard < MAX_AI_STEPS) {
      const actor = nextActor(cursor);
      if (!actor || actor.side === 'ally') break;

      const aiCmd = autoCommand(cursor, ulid());
      if (!aiCmd) break;

      const aiResult = step(cursor, aiCmd);
      if (!aiResult.ok) {
        // 走到这里说明 AI 与规则不一致（AI 产出了非法指令）。不抛错：
        // 玩家的这一步已经落定，抛错会让客户端以为整个提交失败而重试。
        console.warn(
          JSON.stringify({ level: 'warn', msg: '敌方 AI 指令被拒', reason: aiResult.reason, battleId }),
        );
        break;
      }

      applied.push({ cmd: aiCmd, events: aiResult.events });
      cursor = aiResult.state;
      guard += 1;
    }

    const next = cursor;
    const nextActorUnit = nextActor(next);
    const finished = next.status !== 'active';

    const response: BattleCommandResponse = {
      version: next.version,
      stateHash: stateHash(next),
      events: applied.flatMap((a) => a.events.map(toContractEvent)),
      nextActor: nextActorUnit
        ? { side: nextActorUnit.side, slot: nextActorUnit.slot }
        : { side: 'ally', slot: 0 },
      finished,
      view: this.toView(next),
    };

    // CAS：version 不匹配则整笔回滚，绝不覆盖别人推进过的状态
    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.battleSession.updateMany({
        where: { id: battleId, version: state.version, status: 'active' },
        data: {
          version: next.version,
          status: next.status,
          state: this.serializeState(next) as never,
          stateHash: stateHash(next),
          rngCursor: next.rngCursor,
          lastEventSeq: next.eventSeq,
          ...(finished ? { settledAt: new Date() } : {}),
        },
      });
      if (updated.count === 0) {
        throw new AppError('STALE_VERSION', '战斗已被推进，请重新拉取状态', { version: state.version });
      }

      // 敌方那几步也必须落库：回放是「按 seq 顺序重演所有指令」，
      // 少存一条，复算出来的状态就和当时不一样了（AC-011 会当场失败）。
      const base = await tx.battleCommand.count({ where: { battleId } });
      for (let i = 0; i < applied.length; i++) {
        const appliedStep = applied[i]!;
        await tx.battleCommand.create({
          data: {
            id: ulid(),
            battleId,
            seq: base + i,
            commandId: appliedStep.cmd.commandId,
            requestHash: hashSeed(JSON.stringify(appliedStep.cmd))
              .toString(16)
              .padStart(8, '0')
              .repeat(8)
              .slice(0, 64),
            payload: appliedStep.cmd as never,
            // 玩家那条存完整响应（客户端的幂等重放拿到的就是它）；
            // 敌方条目只需要自己的事件，回放时按 payload 重算即可
            resultEvents: (i === 0
              ? response
              : { events: appliedStep.events.map(toContractEvent) }) as never,
          },
        });
      }
    });

    if (finished) await this.settle(playerId, battleId, next);

    return response;
  }

  // ---------------------------------------------------------------- 恢复

  async resume(playerId: string, battleId: string, lastEventSeq = 0): Promise<BattleResumeResponse> {
    const session = await this.loadSession(playerId, battleId);
    const rows = await this.prisma.battleCommand.findMany({
      where: { battleId },
      orderBy: { seq: 'asc' },
    });

    const events: ContractEvent[] = [];
    for (const row of rows) {
      const res = row.resultEvents as unknown as BattleCommandResponse;
      for (const e of res.events ?? []) if (e.seq > lastEventSeq) events.push(e);
    }

    const settlement = await this.prisma.battleSettlement.findUnique({ where: { battleId } });
    const view: BattleSettlementView | null = settlement
      ? {
          outcome: settlement.outcome as BattleSettlementView['outcome'],
          stars: settlement.stars,
          firstClear: settlement.firstClear,
          drops: settlement.drops as unknown as BattleSettlementView['drops'],
        }
      : null;

    // 恢复出来才知道轮到谁：这个信息只有状态机能回答
    const state = this.rehydrate(session);
    const actor = session.status === 'active' ? nextActor(state) : null;

    return {
      battleId,
      status: session.status as BattleResumeResponse['status'],
      version: session.version,
      stateHash: session.stateHash,
      events,
      settlement: view,
      ...(settlement ? {} : { settling: session.status === 'result_pending' }),
      ...(actor ? { nextActor: { side: actor.side, slot: actor.slot } } : {}),
      view: this.toView(state),
    };
  }

  // ---------------------------------------------------------------- 回放

  async replayOf(playerId: string, battleId: string): Promise<{
    battleId: string;
    initSnapshot: BattleInit;
    commands: BattleCommand[];
    roundHashes: Record<number, string>;
  }> {
    const session = await this.loadSession(playerId, battleId);
    const rows = await this.prisma.battleCommand.findMany({
      where: { battleId },
      orderBy: { seq: 'asc' },
    });

    const init = session.initSnapshot as unknown as BattleInit;
    const commands: BattleCommand[] = rows.map((r) => {
      const payload = r.payload as unknown as BattleCommand;
      return {
        commandId: payload.commandId,
        expectedVersion: payload.expectedVersion,
        actorSlot: payload.actorSlot,
        action: payload.action,
        skillId: payload.skillId,
        targetSlots: payload.targetSlots,
        swapSlot: payload.swapSlot,
      };
    });

    // 复算一遍并带上逐回合哈希：客户端拿它做「我看到的和服务器算的一样」的自证
    const out = replayBattle({ init, commands, roundHashes: {} });
    return {
      battleId,
      initSnapshot: { ...init, seed: '' }, // HR-04：回放接口也不下发种子
      commands,
      roundHashes: out.ok ? out.result.roundHashes : {},
    };
  }

  // ---------------------------------------------------------------- 内部

  private loadSession(playerId: string, battleId: string) {
    return this.prisma.battleSession.findFirst({ where: { id: battleId, playerId } }).then((s) => {
      // 不区分「不存在」与「不是你的」：区分了就能被用来探测别人的 battleId
      if (!s) throw new AppError('FORBIDDEN', '战斗不存在或无权访问');
      return s;
    });
  }

  private rehydrate(session: {
    state: unknown;
    initSnapshot: unknown;
  }): BattleState {
    const stored = session.state as unknown as StoredState;
    const init = session.initSnapshot as unknown as BattleInit;
    return { ...stored, init };
  }

  private serializeState(state: BattleState): StoredState {
    // init 单独存 init_snapshot，state 里再背一份技能表等于每场多存几十 KB
    const copy: Record<string, unknown> = { ...state };
    delete copy.init;
    return copy as unknown as StoredState;
  }

  private buildInit(args: {
    battleId: string;
    stageId: string;
    mode: 'story' | 'elite' | 'arena' | 'guide';
    troopBp: number;
    ally: Parameters<typeof toCombatant>[0][];
    enemyWave: { heroTemplateId: string; level: number }[];
  }): BattleInit {
    const allSkills = [
      ...args.ally.flatMap((a) => skillRowsOf(this.config, a.template)),
      ...args.enemyWave.flatMap((e) => skillRowsOf(this.config, this.config.hero(e.heroTemplateId))),
    ];
    const statuses = collectStatusDefs(this.config, allSkills);

    return {
      battleId: args.battleId,
      rulesVersion: RULES_VERSION,
      coreBuild: CORE_BUILD,
      // 种子的唯一来源就是这里：调用方不得传入（HR-04）
      seed: randomBytes(16).toString('hex'),
      mode: args.mode,
      ally: args.ally.map((spec) => {
        const tpl = spec.template;
        return toCombatant(spec, args.troopBp, skillsOf(this.config, tpl));
      }),
      enemy: args.enemyWave.slice(0, 6).map((e, i) => {
        const tpl = this.config.hero(e.heroTemplateId);
        return toCombatant(
          {
            instanceId: `enemy-${args.stageId}-${i}`,
            template: tpl,
            level: e.level,
            star: 0,
            awaken: 0,
            name: `${tpl.name}（敌）`,
          },
          0, // 敌方不吃玩家阵营加成
          skillsOf(this.config, tpl),
        );
      }),
      counterMatrix: buildCounterMatrix(this.config),
      statuses,
    };
  }

  /**
   * 最小结算：写结算记录、推进关卡进度、发首通奖励。
   * 星级口径（PRD 未细化，先按下阵亡数）：0 阵亡 3 星 / 1–2 阵亡 2 星 / 其余 1 星。
   */
  private async settle(playerId: string, battleId: string, state: BattleState): Promise<void> {
    const session = await this.prisma.battleSession.findUnique({ where: { id: battleId } });
    if (!session || session.status === 'settled') return;

    const outcome = state.winner === 'ally' ? 'win' : state.winner === 'draw' ? 'draw' : 'lose';
    const lost = state.units.filter((u) => u.side === 'ally' && !u.alive).length;
    const stars = outcome !== 'win' ? 0 : lost === 0 ? 3 : lost <= 2 ? 2 : 1;

    const stage = session.stageId ? this.config.stage(session.stageId) : null;
    const progress = session.stageId
      ? await this.prisma.stageProgress.findUnique({
          where: { playerId_stageId: { playerId, stageId: session.stageId } },
        })
      : null;
    const firstClear = Boolean(stage) && outcome === 'win' && !progress?.firstClearAt;

    const drops: { assetId: string; amount: number }[] = [];
    if (stage && firstClear) {
      for (const r of stage.firstClearRewards) {
        if (r.min === r.max) drops.push({ assetId: r.assetId, amount: r.min });
      }
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.battleSettlement.upsert({
        where: { battleId },
        create: {
          id: ulid(),
          battleId,
          outcome,
          stars,
          firstClear,
          drops: drops as never,
          damageDealt: BigInt(state.units.filter((u) => u.side === 'enemy').reduce((s, u) => s + (u.maxTroops - u.troops), 0)),
        },
        update: { outcome, stars, firstClear, drops: drops as never },
      });

      if (session.stageId) {
        await tx.stageProgress.upsert({
          where: { playerId_stageId: { playerId, stageId: session.stageId } },
          create: {
            id: ulid(),
            playerId,
            stageId: session.stageId,
            stars,
            firstClearAt: firstClear ? new Date() : null,
          },
          update: {
            stars: Math.max(stars, progress?.stars ?? 0),
            ...(firstClear ? { firstClearAt: new Date() } : {}),
          },
        });
      }

      await tx.battleSession.update({ where: { id: battleId }, data: { status: 'settled' } });
    });

    if (drops.length > 0) {
      await this.wallet.change({
        playerId,
        txnId: `battle_first_clear:${battleId}`,
        reason: 'first_clear',
        configVersion: this.config.version,
        lines: drops.map((d) => ({ assetId: d.assetId as never, delta: d.amount })),
      });
    }
  }

  // ---------------------------------------------------------------- 视图

  /**
   * core 的状态 → 客户端视图。
   *
   * 只挑渲染用得上的字段：`actionValue`、技能冷却表、`init` 里的技能定义都不下发——
   * 客户端要画的是血条和技能按钮，不是把战斗重算一遍。
   */
  private toView(state: BattleState): BattleView {
    const actor = state.status === 'active' ? nextActor(state) : null;

    const units: BattleUnitView[] = state.units.map((u) => ({
      side: u.side,
      slot: u.slot,
      name: u.name,
      arm: u.arm as BattleUnitView['arm'],
      troops: u.troops,
      maxTroops: u.maxTroops,
      morale: u.morale,
      shield: u.shield,
      alive: u.alive,
      defending: u.defending,
      statuses: u.statuses.map((s) => s.id),
    }));

    return {
      round: state.round,
      status: state.status as BattleView['status'],
      activeSlot: { ally: state.activeSlot.ally, enemy: state.activeSlot.enemy },
      units,
      ...(actor ? { nextActor: { side: actor.side, slot: actor.slot } } : {}),
      legalActions: actor ? this.toLegalActions(state, actor.slot) : [],
    };
  }

  /** 合法动作带显示名：客户端不该为了画出按钮而背一份技能表 */
  private toLegalActions(state: BattleState, actorSlot: number): BattleLegalAction[] {
    return listLegalActions(state, actorSlot).map((a) => ({
      action: a.action as BattleLegalAction['action'],
      label: this.labelOf(state, a.action, a.skillId),
      moraleCost: a.moraleCost,
      targetSlots: a.targetSlots,
      legal: a.legal,
      ...(a.skillId !== undefined ? { skillId: a.skillId } : {}),
      ...(a.cooldown !== undefined ? { cooldown: a.cooldown } : {}),
      ...(a.reason !== undefined ? { reason: a.reason } : {}),
    }));
  }

  private labelOf(state: BattleState, action: string, skillId?: string): string {
    if (action === 'attack') return '普攻';
    if (action === 'defend') return '防御';
    if (action === 'swap') return '换将';
    const name = skillId ? this.skillName(state, skillId) : undefined;
    if (!name) return action === 'awaken' ? '觉醒' : '技能';
    return action === 'awaken' ? `觉醒·${name}` : name;
  }

  /** 技能定义挂在每个参战者身上（同一技能双方可能都有），两方都找一遍 */
  private skillName(state: BattleState, skillId: string): string | undefined {
    for (const side of [state.init.ally, state.init.enemy]) {
      for (const combatant of side) {
        const def = combatant.skills[skillId];
        if (def) return def.name;
      }
    }
    return undefined;
  }

  private toStartResponse(
    session: { id: string; version: number; status: string; state: unknown; initSnapshot: unknown },
    staminaCost: number,
    events: ContractEvent[],
  ): BattleStartResponse {
    return {
      battleId: session.id,
      version: session.version,
      status: session.status,
      mode: 'story',
      staminaCost,
      staminaBalance: 0,
      events,
      // 幂等重放也要能画界面：不然「双击开战」的第二次会拿到一个没有画面的响应
      view: this.toView(this.rehydrate(session)),
    } as BattleStartResponse;
  }

  /** 把 core 的拒绝理由翻成玩家能懂的话（错误码仍用 ILLEGAL_ACTION） */
  private explain(reason: string): string {
    const map: Record<string, string> = {
      not_your_turn: '还没轮到这名武将行动',
      skill_not_owned: '该武将没有这个技能',
      skill_exhausted: '技能次数已用尽',
      skill_cooling: '技能还在冷却',
      morale_insufficient: '士气不足',
      no_target: '没有可选的目标',
      bad_target: '目标不合法',
      swap_unavailable: '没有可换上的武将',
      swap_self: '不能和自己换位',
    };
    return map[reason] ?? '指令不合法';
  }
}

function toContractEvent(e: BattleEvent): ContractEvent {
  return {
    seq: e.seq,
    phase: e.phase,
    ...(e.side ? { side: e.side } : {}),
    ...(e.sourceSlot !== undefined ? { sourceSlot: e.sourceSlot } : {}),
    ...(e.targetSlot !== undefined ? { targetSlot: e.targetSlot } : {}),
    ...(e.value !== undefined ? { value: e.value } : {}),
    ...(e.text ? { text: e.text } : {}),
  } as ContractEvent;
}
