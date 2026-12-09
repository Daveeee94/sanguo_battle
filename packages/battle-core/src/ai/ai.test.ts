/**
 * T-26 测试：自动战斗 AI
 *
 * 自检要求原文：「AI 只产出合法动作，同输入同输出」。
 * 这两条都是**可证伪**的，所以测试不写「看起来对」，而是：
 *   - 每一步都真的跑一遍 `validateCommand`，非 null 就失败
 *   - 同一快照跑两遍 `playToEnd`，状态哈希必须逐位相同
 */

import { describe, expect, it } from 'vitest';

import { autoCommand, chooseAction, estimateDamage, playToEnd } from './index';
import { initBattle, nextActor } from '../init';
import { validateCommand } from '../legal';
import { step } from '../turn';
import type { Arm, BattleInit, BattleState, CombatantInit, SkillDef, StatusDef } from '../types';

const ARMS: Arm[] = ['spear', 'cavalry', 'bow', 'strategy', 'siege', 'exotic'];
const MATRIX = Object.fromEntries(ARMS.map((a) => [a, Object.fromEntries(ARMS.map((b) => [b, 1.0]))])) as Record<
  Arm,
  Record<Arm, number>
>;
MATRIX.spear.cavalry = 1.5;
MATRIX.cavalry.bow = 1.5;
MATRIX.bow.spear = 1.5;
MATRIX.exotic.strategy = 1.4;

const STATUSES: Record<string, StatusDef> = {
  stun: { id: 'stun', name: '震慑', kind: 'control', duration: 1, maxStacks: 1 },
};

const SKILLS: Record<string, SkillDef> = {
  atk_basic: { id: 'atk_basic', name: '普攻', kind: 'physical', target: 'active', moraleCost: 0, maxUses: 0, power: 10000 },
  guanyu_a: { id: 'guanyu_a', name: '青龙偃月', kind: 'physical', target: 'active', moraleCost: 1, maxUses: 2, power: 18000 },
  guanyu_b: { id: 'guanyu_b', name: '武圣', kind: 'physical', target: 'active', moraleCost: 2, maxUses: 1, power: 22000 },
  huatuo_a: { id: 'huatuo_a', name: '青囊', kind: 'heal', target: 'all_ally', moraleCost: 1, maxUses: 2, power: 2500 },
  zhangfei_b: { id: 'zhangfei_b', name: '燕人咆哮', kind: 'physical', target: 'all_enemy', moraleCost: 2, maxUses: 1, power: 9000 },
  liaohua_slash: { id: 'liaohua_slash', name: '横刀', kind: 'physical', target: 'active', moraleCost: 1, maxUses: 2, power: 9000 },
};

const HEROES: Record<string, [string, Arm, number, number, number, number, number, string[]]> = {
  guanyu: ['关羽', 'spear', 96, 92, 75, 78, 9800, ['atk_basic', 'guanyu_a', 'guanyu_b']],
  huatuo: ['华佗', 'exotic', 42, 70, 88, 80, 6000, ['atk_basic', 'huatuo_a', 'huatuo_a']],
  zhangfei: ['张飞', 'spear', 91, 95, 62, 74, 10100, ['atk_basic', 'zhangfei_b', 'zhangfei_b']],
  zhaoyun: ['赵云', 'cavalry', 94, 88, 78, 92, 9400, ['atk_basic', 'guanyu_a', 'guanyu_a']],
  machao: ['马超', 'cavalry', 95, 85, 70, 90, 9500, ['atk_basic', 'guanyu_a', 'guanyu_a']],
  huangzhong: ['黄忠', 'bow', 92, 80, 72, 76, 9000, ['atk_basic', 'guanyu_a', 'guanyu_a']],
  liaohua: ['廖化', 'spear', 72, 68, 55, 66, 7200, ['atk_basic', 'liaohua_slash', 'liaohua_slash']],
  zhoucang: ['周仓', 'siege', 70, 74, 48, 60, 7600, ['atk_basic', 'liaohua_slash', 'liaohua_slash']],
};

function mk(id: keyof typeof HEROES, side: 'ally' | 'enemy', slot: number): CombatantInit {
  const h = HEROES[id]!;
  return {
    instanceId: `${id}-${side}-${slot}`,
    templateId: id,
    name: h[0],
    arm: h[1],
    faction: 'shu',
    level: 40,
    stats: { force: h[2], command: h[3], intellect: h[4], speed: h[5], troops: h[6] },
    skillIds: [h[7][0]!, h[7][1]!, h[7][2]!],
    skills: SKILLS,
    factionTroopBp: 0,
    factionActionBarBp: 0,
  };
}

function dueling(): BattleInit {
  return {
    battleId: 'b-ai',
    rulesVersion: 'rules-1',
    coreBuild: 'test',
    seed: 'seed-ai',
    mode: 'story',
    ally: [mk('huatuo', 'ally', 0), mk('guanyu', 'ally', 1)],
    enemy: [mk('liaohua', 'enemy', 0), mk('zhoucang', 'enemy', 1)],
    counterMatrix: MATRIX,
    rules: { slotCount: 2 },
    statuses: STATUSES,
  };
}

function full(): BattleInit {
  return {
    battleId: 'b-ai-6v6',
    rulesVersion: 'rules-1',
    coreBuild: 'test',
    seed: 'seed-ai-6',
    mode: 'story',
    ally: [
      mk('zhaoyun', 'ally', 0),
      mk('machao', 'ally', 1),
      mk('huatuo', 'ally', 2),
      mk('guanyu', 'ally', 3),
      mk('huangzhong', 'ally', 4),
      mk('zhangfei', 'ally', 5),
    ],
    enemy: [
      mk('guanyu', 'enemy', 0),
      mk('zhangfei', 'enemy', 1),
      mk('liaohua', 'enemy', 2),
      mk('zhoucang', 'enemy', 3),
      mk('huangzhong', 'enemy', 4),
      mk('machao', 'enemy', 5),
    ],
    counterMatrix: MATRIX,
    statuses: STATUSES,
  };
}

/** 让关羽（我方 1 号）成为当前行动者：把华佗的条位推到队尾 */
function guanyuFirst(): BattleState {
  const state = initBattle(dueling());
  state.units.find((u) => u.side === 'ally' && u.slot === 0)!.actionValue = 999_999;
  state.activeSlot.ally = 1;
  return state;
}

function hashState(s: BattleState): string {
  return JSON.stringify({
    round: s.round,
    version: s.version,
    winner: s.winner ?? null,
    active: s.activeSlot,
    rng: s.rngCursor,
    units: s.units.map((u) => [u.side, u.slot, u.troops, u.morale, u.alive, u.statuses.length]),
  });
}

describe('T-26 · autoai（只产出合法动作）', () => {
  it('整场每一步都通过服务端校验（AI 不是法外之地）', () => {
    let state = initBattle(full());
    let steps = 0;

    while (state.status === 'active' && steps < 600) {
      const cmd = autoCommand(state, `c${steps}`);
      expect(cmd).not.toBeNull();
      if (!cmd) break;

      // 硬校验：AI 的每一条指令都必须能过 validateCommand
      expect(validateCommand(state, cmd)).toBeNull();

      const res = step(state, cmd);
      expect(res.ok).toBe(true);
      if (!res.ok) break;
      state = res.state;
      steps += 1;
    }

    expect(steps).toBeGreaterThan(0);
    expect(state.status).toBe('result_pending');
  });

  it('同输入同输出：同一快照决策两次完全一致', () => {
    const state = initBattle(full());
    expect(chooseAction(state)).toEqual(chooseAction(state));
  });

  it('同输入同输出：整场跑两遍状态哈希一致', () => {
    const a = playToEnd(initBattle(full()));
    const b = playToEnd(initBattle(full()));
    expect(hashState(a.state)).toBe(hashState(b.state));
    expect(a.decisions).toEqual(b.decisions);
    expect(a.steps).toBe(b.steps);
  });

  it('能自己打完一场 6v6，且不给死循环留机会', () => {
    const result = playToEnd(initBattle(full()));
    expect(result.state.status).toBe('result_pending');
    expect(result.steps).toBeLessThan(600);
    expect(['ally', 'enemy', 'draw']).toContain(result.state.winner);
    expect(result.decisions.length).toBe(result.steps);
  });
});

describe('T-26 · autoai（策略优先级）', () => {
  it('能一击打死时优先斩杀，而不是随手甩技能', () => {
    const state = guanyuFirst();
    state.units.find((u) => u.side === 'enemy' && u.slot === 0)!.troops = 100;

    const choice = chooseAction(state)!;
    expect(choice.why).toContain('斩杀');
    expect(['skill', 'awaken']).toContain(choice.action);
  });

  it('斩杀优先用「最便宜的能打死那招」，把士气留给后面', () => {
    const state = guanyuFirst();
    state.units.find((u) => u.side === 'enemy' && u.slot === 0)!.troops = 100;
    state.units.find((u) => u.side === 'ally' && u.slot === 1)!.morale = 5; // 两招都付得起

    const choice = chooseAction(state)!;
    expect(choice.skillId).toBe('guanyu_a'); // 1 点士气的青龙偃月，不是 2 点的武圣
  });

  it('士气不足时不选主动技，退回普攻', () => {
    const state = guanyuFirst();
    state.units.find((u) => u.side === 'ally' && u.slot === 1)!.morale = 0;

    const choice = chooseAction(state)!;
    expect(choice.action).toBe('attack');
  });

  it('活跃位濒死且候补更完整时换将', () => {
    const state = guanyuFirst();
    state.units.find((u) => u.side === 'ally' && u.slot === 1)!.troops = 1000; // 10%

    const choice = chooseAction(state)!;
    expect(choice.action).toBe('swap');
    expect(choice.swapSlot).toBe(0); // 换华佗上场
    expect(choice.why).toContain('换将');
  });

  it('友军兵力不足时治疗优先于输出', () => {
    const state = initBattle(dueling());
    const actor = nextActor(state)!;
    expect(actor.name).toBe('华佗');

    state.units.find((u) => u.side === 'ally' && u.slot === 1)!.troops = 2000; // 关羽 20%
    const choice = chooseAction(state)!;
    expect(choice.skillId).toBe('huatuo_a');
    expect(choice.why).toContain('治疗');
  });

  it('estimateDamage 不含暴击与浮动（AI 要的是能不能打死）', () => {
    const state = guanyuFirst();
    const actor = state.units.find((u) => u.side === 'ally' && u.slot === 1)!;
    const target = state.units.find((u) => u.side === 'enemy' && u.slot === 0)!;
    const plain = estimateDamage(state, actor, target, SKILLS.guanyu_a!);
    const strong = estimateDamage(state, actor, target, SKILLS.guanyu_b!);
    expect(plain).toBeGreaterThan(0);
    expect(strong).toBeGreaterThan(plain); // 22000 威力 > 18000
  });
});
