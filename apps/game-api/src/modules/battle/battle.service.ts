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
  BattleResumeResponse,
  BattleStartRequest,
  BattleStartResponse,
  BattleSettlementView,
} from '@sanguo/contracts';
import type { ConfigStore } from '@sanguo/config-schema';
import {
  hashSeed,
  initBattle,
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
    const result = step(state, {
      commandId: cmd.commandId,
      expectedVersion: cmd.expectedVersion,
      actorSlot: cmd.actorSlot,
      action: cmd.action,
      skillId: cmd.skillId,
      targetSlots: cmd.targetSlots,
      swapSlot: cmd.swapSlot,
    });

    if (!result.ok) {
      if (result.reason === 'version_mismatch') {
        throw new AppError('STALE_VERSION', '指令版本落后，请以最新状态重下', { version: state.version });
      }
      if (result.reason === 'battle_over') throw new AppError('ILLEGAL_ACTION', '战斗已结束');
      throw new AppError('ILLEGAL_ACTION', this.explain(result.reason));
    }

    const next = result.state;
    const nextActorUnit = nextActor(next);
    const finished = next.status !== 'active';

    const response: BattleCommandResponse = {
      version: next.version,
      stateHash: stateHash(next),
      events: result.events.map(toContractEvent),
      nextActor: nextActorUnit
        ? { side: nextActorUnit.side, slot: nextActorUnit.slot }
        : { side: 'ally', slot: 0 },
      finished,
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

      const seq = await tx.battleCommand.count({ where: { battleId } });
      await tx.battleCommand.create({
        data: {
          id: ulid(),
          battleId,
          seq,
          commandId: cmd.commandId,
          requestHash: hashSeed(JSON.stringify(cmd)).toString(16).padStart(8, '0').repeat(8).slice(0, 64),
          payload: cmd as never,
          resultEvents: response as never,
        },
      });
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
    const actor = session.status === 'active' ? nextActor(this.rehydrate(session)) : null;

    return {
      battleId,
      status: session.status as BattleResumeResponse['status'],
      version: session.version,
      stateHash: session.stateHash,
      events,
      settlement: view,
      ...(settlement ? {} : { settling: session.status === 'result_pending' }),
      ...(actor ? { nextActor: { side: actor.side, slot: actor.slot } } : {}),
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

  private toStartResponse(
    session: { id: string; version: number; status: string },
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
