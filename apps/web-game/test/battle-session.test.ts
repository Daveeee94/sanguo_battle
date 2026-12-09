/**
 * 战斗会话的规则测试（T-36）
 *
 * 这些用例覆盖的是「界面一定会在真实对局里撞上、但肉眼看不出来」的规则：
 * 双击锁、版本号取当前值、打完要等结算、事件去重。
 * 全部不依赖 cc，也不联网。
 */
import { describe, expect, it } from 'vitest';

import { BattleSession, type Intent } from '../assets/scripts/battle/battle-session';
import type {
  BattleCommandResponse,
  BattleLegalAction,
  BattleResumeResponse,
  BattleStartResponse,
  BattleUnitView,
  BattleView,
} from '../assets/scripts/ports/types';

function unit(side: 'ally' | 'enemy', slot: number, over: Partial<BattleUnitView> = {}): BattleUnitView {
  return {
    side,
    slot,
    name: `${side}-${slot}`,
    arm: 'spear',
    troops: 1000,
    maxTroops: 1000,
    morale: 1,
    shield: 0,
    alive: true,
    defending: false,
    statuses: [],
    ...over,
  };
}

function actions(over: Partial<BattleLegalAction>[] = []): BattleLegalAction[] {
  const base: BattleLegalAction[] = [
    { action: 'attack', label: '普攻', moraleCost: 0, targetSlots: [0], legal: true },
    { action: 'defend', label: '防御', moraleCost: 0, targetSlots: [], legal: true },
    {
      action: 'skill',
      skillId: 'guanyu_a',
      label: '青龙偃月',
      moraleCost: 1,
      targetSlots: [0],
      legal: true,
    },
    { action: 'swap', label: '换将', moraleCost: 0, targetSlots: [1, 2], legal: true },
  ];
  return [...base, ...(over as BattleLegalAction[])];
}

function view(over: Partial<BattleView> = {}): BattleView {
  return {
    round: 1,
    status: 'active',
    activeSlot: { ally: 0, enemy: 0 },
    units: [
      unit('ally', 0),
      unit('ally', 1, { troops: 300 }),
      unit('ally', 2, { troops: 900 }),
      unit('enemy', 0, { troops: 700 }),
    ],
    nextActor: { side: 'ally', slot: 0 },
    legalActions: actions(),
    ...over,
  };
}

function startResponse(over: Partial<BattleStartResponse> = {}): BattleStartResponse {
  return {
    battleId: 'b-1',
    version: 0,
    status: 'active',
    mode: 'story',
    staminaCost: 6,
    staminaBalance: 100,
    events: [{ seq: 1, phase: 'battle_start', text: '两军对圆' }],
    view: view(),
    ...over,
  };
}

function commandResponse(over: Partial<BattleCommandResponse> = {}): BattleCommandResponse {
  return {
    version: 1,
    stateHash: 'h',
    events: [{ seq: 2, phase: 'attack', side: 'ally', sourceSlot: 0, targetSlot: 0 }],
    nextActor: { side: 'ally', slot: 1 },
    finished: false,
    view: view({
      round: 1,
      nextActor: { side: 'ally', slot: 1 },
      activeSlot: { ally: 0, enemy: 0 },
    }),
    ...over,
  };
}

function newSession(): BattleSession {
  let n = 0;
  return new BattleSession({ newCommandId: () => `c-${++n}` });
}

describe('T-36 · BattleSession', () => {
  it('开战后轮到我方，面板可用', () => {
    const s = newSession();
    s.start(startResponse());
    expect(s.snapshot().phase).toBe('my_turn');
    expect(s.canAct()).toBe(true);
  });

  it('敌方回合时不能提交（连 beginSubmit 都不该通过）', () => {
    const s = newSession();
    s.start(startResponse({ view: view({ nextActor: { side: 'enemy', slot: 0 } }) }));
    expect(s.canAct()).toBe(false);
    expect(s.snapshot().phase).toBe('finished');
    expect(s.beginSubmit()).toBe(false);
    expect(() => s.buildCommand({ kind: 'attack' })).toThrow();
  });

  it('指令的版本号与行动者取自当前状态，且不传 targetSlots', () => {
    const s = newSession();
    s.start(startResponse());
    s.applyCommand(commandResponse({ version: 7, view: view({ nextActor: { side: 'ally', slot: 1 } }) }));

    const cmd = s.buildCommand({ kind: 'skill', skillId: 'guanyu_a' });
    expect(cmd.expectedVersion).toBe(7);
    // 行动者是 1 号，而不是「一开始点技能的那个 0 号」
    expect(cmd.actorSlot).toBe(1);
    expect(cmd.action).toBe('skill');
    expect(cmd.skillId).toBe('guanyu_a');
    // 目标由服务端解析，客户端传了只会被核对，传错反而整条被拒
    expect(cmd.targetSlots).toBeUndefined();
    expect(cmd.commandId).toBeTruthy();
  });

  it('每次提交都换新的 commandId（复用等于那一步没生效）', () => {
    const s = newSession();
    s.start(startResponse());
    const a = s.buildCommand({ kind: 'attack' });
    const b = s.buildCommand({ kind: 'attack' });
    expect(a.commandId).not.toBe(b.commandId);
  });

  it('请求在飞时锁面板：连点两下只发一条', () => {
    const s = newSession();
    s.start(startResponse());
    expect(s.beginSubmit()).toBe(true);
    expect(s.beginSubmit()).toBe(false);
    expect(s.snapshot().phase).toBe('busy');
  });

  /**
   * 回归用例（真实踩过）：`busy` 曾经和 `phase` 是同一个字段，
   * `recomputePhase` 一看到 busy 就提前返回，于是响应回来也离不开 busy ——
   * 面板永久锁死、战斗只能打一步。这是联调脚本一步就撞上的 bug。
   */
  it('响应回来必须解除 busy', () => {
    const s = newSession();
    s.start(startResponse());
    s.beginSubmit();
    s.applyCommand(commandResponse());
    expect(s.snapshot().phase).toBe('my_turn');
    expect(s.beginSubmit()).toBe(true);
  });

  it('提交失败要解锁，否则面板从此点不动', () => {
    const s = newSession();
    s.start(startResponse());
    s.beginSubmit();
    s.failSubmit('NETWORK');
    expect(s.snapshot().phase).toBe('my_turn');
    expect(s.snapshot().error).toBe('NETWORK');
    expect(s.beginSubmit()).toBe(true);
  });

  it('STALE_VERSION 之后要求重新同步', () => {
    const s = newSession();
    s.start(startResponse());
    s.beginSubmit();
    s.failSubmit('STALE_VERSION', { staleVersion: true });
    expect(s.snapshot().needsResync).toBe(true);
  });

  it('打完了但结算没到 → 停在 finished，不显示胜负', () => {
    const s = newSession();
    s.start(startResponse());
    s.applyCommand(
      commandResponse({
        finished: true,
        view: view({ status: 'result_pending', nextActor: undefined }),
      }),
    );
    const snapshot = s.snapshot();
    expect(snapshot.phase).toBe('finished');
    expect(snapshot.settlement).toBeNull();
  });

  it('resume 拿到结算 → settled，并带上星级与首通信息', () => {
    const s = newSession();
    s.start(startResponse());
    s.applyCommand(commandResponse({ finished: true, view: view({ status: 'result_pending' }) }));

    const resume: BattleResumeResponse = {
      battleId: 'b-1',
      status: 'settled',
      version: 2,
      stateHash: 'h2',
      events: [],
      settlement: { outcome: 'win', stars: 2, firstClear: true, drops: [{ assetId: 'gold', amount: 500 }] },
      view: view({ status: 'settled', nextActor: undefined }),
    };
    s.applyResume(resume);

    const snapshot = s.snapshot();
    expect(snapshot.phase).toBe('settled');
    expect(snapshot.settlement?.stars).toBe(2);
    expect(snapshot.settlement?.firstClear).toBe(true);
  });

  it('事件按 seq 去重并按上限截尾', () => {
    const s = new BattleSession({ newCommandId: () => 'c', logLimit: 4 });
    s.start(startResponse({ events: [{ seq: 1, phase: 'battle_start' }] }));
    s.applyCommand(
      commandResponse({
        events: [
          { seq: 1, phase: 'battle_start' }, // 重复：断线恢复时会重叠
          { seq: 2, phase: 'attack' },
          { seq: 3, phase: 'damage', value: 12 },
        ],
      }),
    );
    const log = s.snapshot().log;
    expect(log.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(s.nextSeqForResume).toBe(3);

    s.applyCommand(
      commandResponse({
        events: [
          { seq: 4, phase: 'damage' },
          { seq: 5, phase: 'damage' },
          { seq: 6, phase: 'damage' },
        ],
      }),
    );
    expect(s.snapshot().log).toHaveLength(4);
    expect(s.snapshot().log.at(-1)?.seq).toBe(6);
  });

  it('换将只能换到合法候补位', () => {
    const s = newSession();
    s.start(startResponse());
    expect(s.buildCommand({ kind: 'swap', slot: 2 }).swapSlot).toBe(2);
    expect(() => s.buildCommand({ kind: 'swap', slot: 9 }) as Intent).toThrow();
  });
});
