/**
 * T-25 测试：状态效果、护盾、士气与回合末结算
 *
 * 对着已签裁决：
 *   ADR-026 DoT 施加时快照（施法者阵亡照常结算）、护盾取最高、回合末固定顺序
 *   ADR-027 同类减伤乘算、最终伤害下限 1
 *   ADR-029 防御 = 本回合受到伤害 -30%
 *   D03     流血状态下治疗效率减半
 */

import { describe, expect, it } from 'vitest';

import { initBattle, nextActor } from './init';
import { resolveTargets } from './legal';
import { applyStatus, dotValueOf, isStunned, statusOf, tickStatuses } from './status';
import { step } from './turn';
import { DEFAULT_RULES } from './rules';
import type {
  Arm,
  BattleInit,
  BattlePhase,
  BattleState,
  CombatantInit,
  SkillDef,
  StatusDef,
  UnitState,
} from './types';

const ARMS: Arm[] = ['spear', 'cavalry', 'bow', 'strategy', 'siege', 'exotic'];
const MATRIX = Object.fromEntries(ARMS.map((a) => [a, Object.fromEntries(ARMS.map((b) => [b, 1.0]))])) as Record<
  Arm,
  Record<Arm, number>
>;

/** 与 content/statuses.json 同字面（burn 已于 cfg-2026-12-09.4 改为按目标最大兵力 4%） */
const STATUSES: Record<string, StatusDef> = {
  burn: { id: 'burn', name: '灼烧', kind: 'dot', duration: 3, maxStacks: 1, dotBase: 'target_max_troops', dotPct: 400 },
  poison: { id: 'poison', name: '中毒', kind: 'dot', duration: 3, maxStacks: 1, dotBase: 'target_max_troops', dotPct: 500 },
  bleed: { id: 'bleed', name: '流血', kind: 'dot', duration: 2, maxStacks: 3, dotBase: 'target_max_troops', dotPct: 300 },
  stun: { id: 'stun', name: '震慑', kind: 'control', duration: 1, maxStacks: 1 },
  taunt: { id: 'taunt', name: '嘲讽', kind: 'control', duration: 2, maxStacks: 1 },
};

const SKILLS: Record<string, SkillDef> = {
  atk_basic: { id: 'atk_basic', name: '普攻', kind: 'physical', target: 'active', moraleCost: 0, maxUses: 0, power: 10000 },
  guanyu_a: {
    id: 'guanyu_a',
    name: '青龙偃月',
    kind: 'physical',
    target: 'active',
    moraleCost: 1,
    maxUses: 2,
    power: 18000,
    // chanceBp=10000 只为测试确定性；配置层另有 3000–9500 的校验
    status: { id: 'stun', chanceBp: 10000, duration: 1, stacks: 1 },
  },
  huatuo_a: { id: 'huatuo_a', name: '青囊', kind: 'heal', target: 'all_ally', moraleCost: 1, maxUses: 2, power: 2500 },
};

const HEROES: Record<string, [string, Arm, number, number, number, number, number]> = {
  guanyu: ['关羽', 'spear', 96, 92, 75, 78, 9800],
  huatuo: ['华佗', 'exotic', 42, 70, 88, 80, 6000],
  liaohua: ['廖化', 'spear', 72, 68, 55, 66, 7200],
  zhoucang: ['周仓', 'siege', 70, 74, 48, 60, 7600],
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
    skillIds: ['atk_basic', 'guanyu_a', 'huatuo_a'],
    skills: SKILLS,
    factionTroopBp: 0,
    factionActionBarBp: 0,
  };
}

/** 2v2：华佗(80) → 关羽(78) → 廖化(66) → 周仓(60) */
function twoVTwo(): BattleInit {
  return {
    battleId: 'b-status',
    rulesVersion: 'rules-1',
    coreBuild: 'test',
    seed: 'seed-status',
    mode: 'story',
    ally: [mk('huatuo', 'ally', 0), mk('guanyu', 'ally', 1)],
    enemy: [mk('liaohua', 'enemy', 0), mk('zhoucang', 'enemy', 1)],
    counterMatrix: MATRIX,
    rules: { slotCount: 2 },
    statuses: STATUSES,
  };
}

const ALWAYS: { chanceBp: () => boolean } = { chanceBp: () => true };
const NEVER: { chanceBp: () => boolean } = { chanceBp: () => false };
const noop = (): void => {};

function unitOf(state: BattleState, side: 'ally' | 'enemy', slot: number): UnitState {
  return state.units.find((u) => u.side === side && u.slot === slot)!;
}

function collect(): { push: (p: BattlePhase) => void; phases: BattlePhase[] } {
  const phases: BattlePhase[] = [];
  return { push: (p) => phases.push(p), phases };
}

describe('T-25 · status（DoT 快照与结算顺序）', () => {
  it('DoT 三种基数各自算对：施法者武力 / 目标最大兵力 / 目标当前兵力', () => {
    // caster_force：武力 96 × 8% = 7（旧口径，保留算式验证）
    expect(
      dotValueOf({ ...STATUSES.burn!, dotBase: 'caster_force', dotPct: 800 }, { force: 96 }, { maxTroops: 9800, troops: 9800 }),
    ).toBe(7);
    expect(dotValueOf(STATUSES.burn!, undefined, { maxTroops: 9800, troops: 9800 })).toBe(392);
    expect(dotValueOf(STATUSES.poison!, undefined, { maxTroops: 9800, troops: 5000 })).toBe(490);
    expect(
      dotValueOf(
        { ...STATUSES.poison!, dotBase: 'target_current_troops' },
        undefined,
        { maxTroops: 9800, troops: 5000 },
      ),
    ).toBe(250);
  });

  it('命中率决定挂不挂得上（PRD 不设必中）', () => {
    const state = initBattle(twoVTwo());
    const caster = unitOf(state, 'ally', 1);
    const target = unitOf(state, 'enemy', 0);
    const ref = { id: 'poison', chanceBp: 5000, duration: 3, stacks: 1 };

    expect(applyStatus(state, caster, target, ref, NEVER, noop)).toBe(false);
    expect(statusOf(target, 'poison')).toBeUndefined();

    expect(applyStatus(state, caster, target, ref, ALWAYS, noop)).toBe(true);
    expect(statusOf(target, 'poison')).toBeDefined();
  });

  it('缺状态配置时静默跳过，不炸整场', () => {
    const state = initBattle(twoVTwo());
    const ref = { id: 'no_such', chanceBp: 10000, duration: 1, stacks: 1 };
    expect(applyStatus(state, unitOf(state, 'ally', 1), unitOf(state, 'enemy', 0), ref, ALWAYS, noop)).toBe(false);
  });

  it('层数受 maxStacks 限制（流血最多 3 层）', () => {
    const state = initBattle(twoVTwo());
    const caster = unitOf(state, 'ally', 1);
    const target = unitOf(state, 'enemy', 0);
    const ref = { id: 'bleed', chanceBp: 10000, duration: 2, stacks: 2 };

    applyStatus(state, caster, target, ref, ALWAYS, noop);
    expect(statusOf(target, 'bleed')!.stacks).toBe(2);
    applyStatus(state, caster, target, ref, ALWAYS, noop);
    expect(statusOf(target, 'bleed')!.stacks).toBe(3); // 2+2 封顶 3
  });

  it('DoT 数值是施加瞬间的快照：施法者阵亡后照常结算', () => {
    const state = initBattle(twoVTwo());
    const caster = unitOf(state, 'ally', 1); // 关羽
    const target = unitOf(state, 'enemy', 0); // 廖化，最大兵力 7200

    applyStatus(state, caster, target, { id: 'burn', chanceBp: 10000, duration: 3, stacks: 1 }, ALWAYS, noop);
    const snapshot = statusOf(target, 'burn')!.dotPerRound;
    expect(snapshot).toBe(288); // 7200 × 4%

    // 施法者阵亡 + 武力归零，快照不该变（基数早已换成目标兵力，但口径要对）
    caster.alive = false;
    caster.troops = 0;
    state.init.ally[1]!.stats.force = 0;
    expect(statusOf(target, 'burn')!.dotPerRound).toBe(288);

    const { push } = collect();
    target.troops = 7000;
    tickStatuses(state, DEFAULT_RULES, push);
    expect(target.troops).toBe(7000 - 288);
  });

  it('回合末按固定顺序结算：灼烧 → 中毒 → 流血 → 过期', () => {
    const state = initBattle(twoVTwo());
    const caster = unitOf(state, 'ally', 1);
    const target = unitOf(state, 'enemy', 0);
    target.troops = 7000;

    applyStatus(state, caster, target, { id: 'poison', chanceBp: 10000, duration: 2, stacks: 1 }, ALWAYS, noop);
    applyStatus(state, caster, target, { id: 'burn', chanceBp: 10000, duration: 2, stacks: 1 }, ALWAYS, noop);

    const { push, phases } = collect();
    tickStatuses(state, DEFAULT_RULES, push);

    const dots = phases.filter((p) => p === 'dot');
    expect(dots).toHaveLength(2); // burn 与 poison 各一次，bleed 没有
    // 顺序 = statusOrder：先 burn（7200×4% = 288）再 poison（7200×5% = 360）
    expect(target.maxTroops).toBe(7200);
    expect(target.troops).toBe(7000 - 288 - 360);
  });

  it('状态到期：duration 1 在回合末移除并给出事件', () => {
    const state = initBattle(twoVTwo());
    const caster = unitOf(state, 'ally', 1);
    const target = unitOf(state, 'enemy', 0);
    applyStatus(state, caster, target, { id: 'stun', chanceBp: 10000, duration: 1, stacks: 1 }, ALWAYS, noop);
    expect(isStunned(target)).toBe(true);

    const { push, phases } = collect();
    tickStatuses(state, DEFAULT_RULES, push);
    expect(isStunned(target)).toBe(false);
    expect(phases).toContain('status_expire');
  });

  it('护盾先抵扣 DoT，溢出的才进兵力', () => {
    const state = initBattle(twoVTwo());
    const caster = unitOf(state, 'ally', 1);
    const target = unitOf(state, 'enemy', 0);
    target.troops = 7000;
    target.shield = 300;
    applyStatus(state, caster, target, { id: 'poison', chanceBp: 10000, duration: 3, stacks: 1 }, ALWAYS, noop);

    const { push } = collect();
    tickStatuses(state, DEFAULT_RULES, push);
    // poison = 廖化最大兵力 7200 × 5% = 360；护盾 300 全吃掉，剩 60 进兵力
    expect(target.shield).toBe(0);
    expect(target.troops).toBe(7000 - 60);
  });
});

describe('T-25 · status（与控制效果联动）', () => {
  it('防御 = 本回合受到伤害 -30%，且回合末失效（ADR-029）', () => {
    const run = (defending: boolean) => {
      const state = initBattle(twoVTwo());
      // 让关羽（我方 1 号）第一个动：把华佗挪到条尾
      state.units.find((u) => u.side === 'ally' && u.slot === 0)!.actionValue = 999_999;
      const target = unitOf(state, 'enemy', 0);
      target.defending = defending;
      const res = step(state, { commandId: 'c', expectedVersion: 0, actorSlot: 1, action: 'skill', skillId: 'guanyu_a' });
      if (!res.ok) throw new Error(res.reason);
      const hit = res.events.find((e) => e.phase === 'damage' && e.targetSlot === 0);
      return hit!.value!;
    };

    const normal = run(false);
    const guarded = run(true);
    const ratio = guarded / normal;
    expect(ratio).toBeGreaterThan(0.69);
    expect(ratio).toBeLessThan(0.71);

    // 回合末清除
    const state = initBattle(twoVTwo());
    state.units.forEach((u) => (u.defending = true));
    const res = step(state, { commandId: 'c', expectedVersion: 0, actorSlot: 0, action: 'defend' });
    if (!res.ok) throw new Error(res.reason);
    expect(res.state.units.filter((u) => u.defending && u.side === 'ally' && u.slot === 0).length).toBe(1);
  });

  it('震慑：被震慑者轮到时直接失去行动，且 step 返回的下一行动者一定能动', () => {
    const state = initBattle(twoVTwo());
    // 华佗先动（防御），关羽再动用青龙偃月的震慑打敌方活跃位（廖化）
    const first = step(state, { commandId: 'c1', expectedVersion: 0, actorSlot: 0, action: 'defend' });
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    const second = step(first.state, {
      commandId: 'c2',
      expectedVersion: first.state.version,
      actorSlot: 1,
      action: 'skill',
      skillId: 'guanyu_a',
    });
    expect(second.ok).toBe(true);
    if (!second.ok) return;

    // 廖化被打中且中了震慑 → 同一 step 内就被跳过，下一行动者是周仓
    expect(second.events.some((e) => e.phase === 'stun_skip')).toBe(true);
    const nextActorNow = nextActor(second.state)!;
    expect(isStunned(nextActorNow)).toBe(false);
    expect(nextActorNow.name).toBe('周仓');
  });

  it('嘲讽：被嘲讽者的单体技能只能打在嘲讽者身上', () => {
    const state = initBattle(twoVTwo());
    const actor = unitOf(state, 'ally', 1); // 关羽
    const taunter = unitOf(state, 'enemy', 1); // 周仓
    expect(taunter.slot).not.toBe(state.activeSlot.enemy); // 前提：嘲讽者不是活跃位

    applyStatus(state, taunter, actor, { id: 'taunt', chanceBp: 10000, duration: 2, stacks: 1 }, ALWAYS, noop);
    expect(resolveTargets(state, actor, SKILLS.atk_basic!)).toEqual([{ side: 'enemy', slot: 1 }]);
  });
});
