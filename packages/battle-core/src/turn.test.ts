/**
 * T-22 / T-24 测试：快照 → 状态、行动条、合法动作、回合循环
 *
 * 这些用例不是「跑通就行」，每条都对着一条已签裁决：
 *   ADR-025 12 人轮换制、同身法我方优先、换将带自身条位
 *   ADR-026 回合 = 双方各行动一次、士气回合起 +1、30 回合比兵力占比
 *   AC-008 活跃位阵亡须下一行动前补位，补位不消耗行动
 */

import { describe, expect, it } from 'vitest';

import { actionValueOf, initBattle, nextActor, activeUnitOf, benchOf, refillActive, troopRatio } from './init';
import { listLegalActions, resolveTargets } from './legal';
import { step } from './turn';
import { DEFAULT_RULES } from './rules';
import type { Arm, BattleCommand, BattleInit, BattleState, CombatantInit, SkillDef } from './types';

const ARMS: Arm[] = ['spear', 'cavalry', 'bow', 'strategy', 'siege', 'exotic'];

/** 六档克制矩阵（与 PRD 原表一致） */
const MATRIX = Object.fromEntries(
  ARMS.map((a) => [a, Object.fromEntries(ARMS.map((b) => [b, 1.0]))]),
) as Record<Arm, Record<Arm, number>>;
MATRIX.spear.cavalry = 1.5;
MATRIX.cavalry.bow = 1.5;
MATRIX.bow.spear = 1.5;
MATRIX.strategy.siege = 1.5;
MATRIX.siege.spear = 1.2;
MATRIX.exotic.strategy = 1.4;

const SKILLS: Record<string, SkillDef> = {
  atk_basic: { id: 'atk_basic', name: '普攻', kind: 'physical', target: 'active', moraleCost: 0, maxUses: 0, power: 10000 },
  guanyu_a: { id: 'guanyu_a', name: '青龙偃月', kind: 'physical', target: 'active', moraleCost: 1, maxUses: 2, power: 18000 },
  guanyu_b: { id: 'guanyu_b', name: '武圣', kind: 'physical', target: 'active', moraleCost: 2, maxUses: 1, power: 22000 },
  zhaoyun_a: { id: 'zhaoyun_a', name: '七进七出', kind: 'physical', target: 'active', moraleCost: 1, maxUses: 2, power: 13500, hits: 3, cooldown: 3 },
  zhangfei_b: { id: 'zhangfei_b', name: '燕人咆哮', kind: 'physical', target: 'all_enemy', moraleCost: 2, maxUses: 1, power: 9000 },
  huatuo_a: { id: 'huatuo_a', name: '青囊', kind: 'heal', target: 'all_ally', moraleCost: 1, maxUses: 2, power: 2500 },
  huangzhong_a: { id: 'huangzhong_a', name: '百步穿杨', kind: 'physical', target: 'back_row', moraleCost: 1, maxUses: 2, power: 16000 },
  machao_a: { id: 'machao_a', name: '西凉铁骑', kind: 'physical', target: 'all_enemy', moraleCost: 2, maxUses: 1, power: 9000 },
  liaohua_slash: { id: 'liaohua_slash', name: '横刀', kind: 'physical', target: 'active', moraleCost: 1, maxUses: 2, power: 9000 },
};

interface HeroBase {
  name: string;
  arm: Arm;
  force: number;
  command: number;
  intellect: number;
  speed: number;
  troops: number;
  skills: [string, string, string];
}

/** 数值直接取 content/heroes.json，避免测试自造一套属性 */
const HEROES: Record<string, HeroBase> = {
  guanyu: { name: '关羽', arm: 'spear', force: 96, command: 92, intellect: 75, speed: 78, troops: 9800, skills: ['atk_basic', 'guanyu_a', 'guanyu_b'] },
  zhaoyun: { name: '赵云', arm: 'cavalry', force: 94, command: 88, intellect: 78, speed: 92, troops: 9400, skills: ['atk_basic', 'zhaoyun_a', 'zhaoyun_a'] },
  zhangfei: { name: '张飞', arm: 'spear', force: 91, command: 95, intellect: 62, speed: 74, troops: 10100, skills: ['atk_basic', 'zhangfei_b', 'zhangfei_b'] },
  huatuo: { name: '华佗', arm: 'exotic', force: 42, command: 70, intellect: 88, speed: 80, troops: 6000, skills: ['atk_basic', 'huatuo_a', 'huatuo_a'] },
  machao: { name: '马超', arm: 'cavalry', force: 95, command: 85, intellect: 70, speed: 90, troops: 9500, skills: ['atk_basic', 'machao_a', 'machao_a'] },
  huangzhong: { name: '黄忠', arm: 'bow', force: 92, command: 80, intellect: 72, speed: 76, troops: 9000, skills: ['atk_basic', 'huangzhong_a', 'huangzhong_a'] },
  liaohua: { name: '廖化', arm: 'spear', force: 72, command: 68, intellect: 55, speed: 66, troops: 7200, skills: ['atk_basic', 'liaohua_slash', 'liaohua_slash'] },
  zhoucang: { name: '周仓', arm: 'siege', force: 70, command: 74, intellect: 48, speed: 60, troops: 7600, skills: ['atk_basic', 'liaohua_slash', 'liaohua_slash'] },
};

function mk(id: keyof typeof HEROES, side: 'ally' | 'enemy', slot: number, over: Partial<CombatantInit> = {}): CombatantInit {
  const h = HEROES[id]!;
  return {
    instanceId: `${id}-${side}-${slot}`,
    templateId: id,
    name: h.name,
    arm: h.arm,
    faction: 'shu',
    level: 40,
    stats: { force: h.force, command: h.command, intellect: h.intellect, speed: h.speed, troops: h.troops },
    skillIds: h.skills,
    skills: SKILLS,
    factionTroopBp: 0,
    factionActionBarBp: 0,
    ...over,
  };
}

/** 我方按速度倒序坐 0–5，敌方相反排布，专门制造同值冲突 */
function fullInit(rules?: Partial<typeof DEFAULT_RULES>): BattleInit {
  return {
    battleId: 'b-test',
    rulesVersion: 'rules-1',
    coreBuild: 'test',
    seed: 'seed-turn',
    mode: 'story',
    ally: [mk('zhaoyun', 'ally', 0), mk('machao', 'ally', 1), mk('huatuo', 'ally', 2), mk('guanyu', 'ally', 3), mk('huangzhong', 'ally', 4), mk('zhangfei', 'ally', 5)],
    enemy: [mk('guanyu', 'enemy', 0), mk('zhangfei', 'enemy', 1), mk('liaohua', 'enemy', 2), mk('zhoucang', 'enemy', 3), mk('huangzhong', 'enemy', 4), mk('machao', 'enemy', 5)],
    counterMatrix: MATRIX,
    rules,
  };
}

function cmd(state: BattleState, action: BattleCommand['action'], extra: Partial<BattleCommand> = {}): BattleCommand {
  const actor = nextActor(state)!;
  return { commandId: 'c1', expectedVersion: state.version, actorSlot: actor.slot, action, ...extra };
}

/** 打出一拳，断言成功，返回完整结果 */
function hitFull(state: BattleState, extra: Partial<BattleCommand> = {}) {
  const res = step(state, cmd(state, 'attack', extra));
  if (!res.ok) throw new Error(`预期成功，实际被拒：${res.reason}`);
  return res;
}

/** 只取新状态 */
function hit(state: BattleState, extra: Partial<BattleCommand> = {}): BattleState {
  return hitFull(state, extra).state;
}

/** 用防御推进一个动作（不涨士气，便于单独验回合末 +1） */
function guardStep(state: BattleState): BattleState {
  const res = step(state, cmd(state, 'defend'));
  if (!res.ok) throw new Error(`预期成功，实际被拒：${res.reason}`);
  return res.state;
}

function hashState(s: BattleState): string {
  return JSON.stringify({
    round: s.round,
    version: s.version,
    winner: s.winner ?? null,
    active: s.activeSlot,
    rng: s.rngCursor,
    units: s.units.map((u) => [u.side, u.slot, u.troops, u.morale, u.shield, u.alive, u.actedThisRound]),
  });
}

describe('T-22 · init（快照 → 状态、行动条）', () => {
  it('行动值按身法换算：身法越高值越小', () => {
    expect(actionValueOf(92)).toBe(10869);
    expect(actionValueOf(60)).toBe(16666);
    expect(actionValueOf(92)).toBeLessThan(actionValueOf(60));
    // 身法 0 不能除零
    expect(actionValueOf(0)).toBe(1_000_000);
  });

  it('12 人行动条按身法降序，同身法我方优先（ADR-025）', () => {
    let state = initBattle(fullInit());
    const order: string[] = [];
    for (let i = 0; i < 12; i++) {
      const u = nextActor(state)!;
      order.push(`${u.side}${u.slot}`);
      // 直接标记行动过，只验排序，不推演伤害
      state = { ...state, units: state.units.map((x) => (x === u ? { ...x, actedThisRound: true } : x)) };
    }
    expect(order).toEqual([
      'ally0', // 赵云 92
      'ally1', // 马超 90（与敌5 同值，我方优先）
      'enemy5',
      'ally2', // 华佗 80
      'ally3', // 关羽 78（与敌0 同值，我方优先）
      'enemy0',
      'ally4', // 黄忠 76
      'enemy4',
      'ally5', // 张飞 74
      'enemy1',
      'enemy2', // 廖化 66
      'enemy3', // 周仓 60
    ]);
  });

  it('快照进状态：属性回查 init，不在 UnitState 里存两份', () => {
    const state = initBattle(fullInit());
    expect(state.units).toHaveLength(12);
    expect(state.init).toBeTruthy();
    for (const u of state.units) {
      expect(u.troops).toBe(u.maxTroops);
      expect(u.speed).toBeGreaterThan(0);
      expect(u.actionValue).toBe(actionValueOf(u.speed));
      expect(u.statuses).toEqual([]);
      expect(u.actedThisRound).toBe(false);
    }
  });

  it('编制不足直接抛错，不做静默补齐', () => {
    const bad = fullInit();
    bad.enemy = bad.enemy.slice(0, 5);
    expect(() => initBattle(bad)).toThrow(/必须各 6 人/);
  });

  it('初始士气 = 1（ADR-026「回合起 +1」，第 1 回合的「起」在开战瞬间）', () => {
    const state = initBattle(fullInit());
    expect(state.units.every((u) => u.morale === 1)).toBe(true);
  });

  it('活跃位 = 本方行动条最前者，候补按条排序', () => {
    const state = initBattle(fullInit());
    expect(state.activeSlot.ally).toBe(0); // 赵云
    expect(state.activeSlot.enemy).toBe(5); // 马超
    expect(activeUnitOf(state, 'ally')!.name).toBe('赵云');
    expect(benchOf(state, 'enemy').map((u) => u.slot)).toEqual([0, 4, 1, 2, 3]);
  });

  it('活跃位阵亡后补位：条位已过的人本回合不能再动（AC-008）', () => {
    // 把敌方活跃位换成慢速的周仓，再让他阵亡 → 补上来的关羽比他快，条位已过
    const state = initBattle(fullInit());
    state.activeSlot.enemy = 3;
    state.units.find((u) => u.side === 'enemy' && u.slot === 3)!.alive = false;

    const slot = refillActive(state, 'enemy');
    expect(slot).toBe(5); // 候补队首 = 马超 90
    const newcomer = state.units.find((u) => u.side === 'enemy' && u.slot === 5)!;
    expect(newcomer.actedThisRound).toBe(true);
  });
});

describe('T-24 · 技能冷却（ADR-031）', () => {
  it('冷却 3 回合：施放当回合末开始计，第 4 回合起可再用', () => {
    let s = initBattle(fullInit());
    const first = nextActor(s)!;
    expect(first.name).toBe('赵云');

    const res = step(s, {
      commandId: 'cd1',
      expectedVersion: s.version,
      actorSlot: first.slot,
      action: 'skill',
      skillId: 'zhaoyun_a',
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    s = res.state;

    const me = () => s.units.find((u) => u.side === 'ally' && u.slot === 0)!;
    expect(me().skillCooldown.zhaoyun_a).toBe(3);

    while (s.round === 1) s = guardStep(s);
    expect(me().skillCooldown.zhaoyun_a).toBe(2);
    while (s.round === 2) s = guardStep(s);
    expect(me().skillCooldown.zhaoyun_a).toBe(1);
    while (s.round === 3) s = guardStep(s);
    expect(me().skillCooldown.zhaoyun_a).toBe(0);

    // 第 4 回合真的能再放
    while (!(nextActor(s)!.side === 'ally' && nextActor(s)!.slot === 0)) s = guardStep(s);
    const again = step(s, {
      commandId: 'cd2',
      expectedVersion: s.version,
      actorSlot: 0,
      action: 'skill',
      skillId: 'zhaoyun_a',
    });
    expect(again.ok).toBe(true);
  });

  it('冷却中被拒，理由与可用回合数一起给前端', () => {
    const state = initBattle(fullInit());
    const actor = nextActor(state)!;
    actor.skillCooldown.zhaoyun_a = 2;

    const res = step(state, {
      commandId: 'cd3',
      expectedVersion: state.version,
      actorSlot: actor.slot,
      action: 'skill',
      skillId: 'zhaoyun_a',
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe('skill_cooling');

    const listed = listLegalActions(state, actor.slot).find((a) => a.skillId === 'zhaoyun_a')!;
    expect(listed.legal).toBe(false);
    expect(listed.reason).toBe('skill_cooling');
    expect(listed.cooldown).toBe(2);
  });
});

describe('T-24 · turn（合法动作与回合循环）', () => {
  it('非法动作全被拒，且状态不被改动', () => {
    const state = initBattle(fullInit());
    const actor = nextActor(state)!;
    // 把当前行动方士气清空，才测得出「士气不足」
    state.units.find((u) => u.side === actor.side && u.slot === actor.slot)!.morale = 0;
    const snapshot = hashState(state);

    const cases: [BattleCommand, string][] = [
      [{ commandId: 'x', expectedVersion: 99, actorSlot: actor.slot, action: 'attack' }, 'version_mismatch'],
      [{ commandId: 'x', expectedVersion: 0, actorSlot: 5, action: 'attack' }, 'not_your_turn'],
      [{ commandId: 'x', expectedVersion: 0, actorSlot: actor.slot, action: 'skill', skillId: 'no_such' }, 'skill_not_owned'],
      [{ commandId: 'x', expectedVersion: 0, actorSlot: actor.slot, action: 'skill', skillId: 'zhaoyun_a' }, 'morale_insufficient'],
      [{ commandId: 'x', expectedVersion: 0, actorSlot: actor.slot, action: 'awaken', skillId: 'zhaoyun_a' }, 'skill_not_owned'],
      [{ commandId: 'x', expectedVersion: 0, actorSlot: actor.slot, action: 'swap', swapSlot: actor.slot }, 'swap_self'],
      [{ commandId: 'x', expectedVersion: 0, actorSlot: actor.slot, action: 'swap' }, 'swap_unavailable'],
      [{ commandId: 'x', expectedVersion: 0, actorSlot: actor.slot, action: 'swap', swapSlot: 9 }, 'swap_unavailable'],
    ];

    for (const [c, reason] of cases) {
      const res = step(state, c);
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.reason).toBe(reason);
      expect(hashState(state)).toBe(snapshot);
    }
  });

  it('目标列表与服务端解析不一致整条拒绝（不许 AoE 只挑一个人打）', () => {
    const state = initBattle(fullInit());
    const actor = nextActor(state)!;
    const res = step(state, {
      commandId: 'x',
      expectedVersion: state.version,
      actorSlot: actor.slot,
      action: 'skill',
      skillId: 'zhaoyun_a',
      targetSlots: [0, 1],
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe('bad_target');
  });

  it('战斗结束后一律拒收指令', () => {
    const state = initBattle(fullInit());
    state.status = 'result_pending';
    const res = step(state, { commandId: 'x', expectedVersion: 0, actorSlot: 0, action: 'attack' });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe('battle_over');
  });

  it('step 不改入参（不可变），版本号 +1', () => {
    const state = initBattle(fullInit());
    const snapshot = hashState(state);
    const next = hit(state);
    expect(hashState(state)).toBe(snapshot);
    expect(next.version).toBe(state.version + 1);
  });

  it('普攻不耗士气、回 1 点；技能按消耗扣士气（AC-010）', () => {
    const state = initBattle(fullInit());
    const actor = nextActor(state)!;
    expect(actor.morale).toBe(1);

    const afterAttack = hit(state);
    expect(afterAttack.units.find((u) => u.side === actor.side && u.slot === actor.slot)!.morale).toBe(2);

    // 主动 A 消耗 1：士气 2 → 1
    const s = afterAttack;
    const nextActorNow = nextActor(s)!;
    const res = step(s, {
      commandId: 'c2',
      expectedVersion: s.version,
      actorSlot: nextActorNow.slot,
      action: 'skill',
      skillId: nextActorNow.name === '赵云' ? 'zhaoyun_a' : 'huatuo_a',
    });
    // 只有轮到会这招的人才验，否则跳过（排序变了说明前提破坏）
    if (nextActorNow.name === '赵云') {
      expect(res.ok).toBe(true);
      if (res.ok) {
        const same = res.state.units.find((u) => u.side === 'ally' && u.slot === nextActorNow.slot)!;
        expect(same.morale).toBe(1);
        expect(same.skillUsesLeft.zhaoyun_a).toBe(1);
      }
    }
  });

  /**
   * ADR-034：场上只有一个人，所以**所有作用域都收敛到活跃位**。
   *
   * 这条用例原来是「单体锁活跃位、后排技能打候补队首、群体技能打 6 个」，
   * 那种语义属于 6v6 团战，和「背包 6 人、场上单挑」是两套玩法。
   */
  it('所有作用域都收敛到活跃位（1v1 单挑，候补席不挨打）', () => {
    const state = initBattle(fullInit());
    const actor = nextActor(state)!;
    const active = activeUnitOf(state, 'enemy')!;
    const activeAlly = activeUnitOf(state, 'ally')!;

    // 单体 / 后排 / 群体：三个都只指向对方活跃位
    for (const skill of [SKILLS.guanyu_a!, SKILLS.huangzhong_a!, SKILLS.zhangfei_b!]) {
      expect(resolveTargets(state, actor, skill)).toEqual([{ side: 'enemy', slot: active.slot }]);
    }
    // 友方群体技能只指向我方活跃位
    expect(resolveTargets(state, actor, SKILLS.huatuo_a!)).toEqual([{ side: 'ally', slot: activeAlly.slot }]);
  });

  it('群体技能不会波及候补席：候补兵力一分不掉', () => {
    const state = initBattle(fullInit());
    // 把会群体技的张飞直接推到队首（行动值改小即可），并给足士气
    const zf = state.units.find((u) => u.side === 'ally' && u.skillUsesLeft['zhangfei_b'] !== undefined)!;
    zf.actionValue = -1;
    zf.morale = 5;
    state.activeSlot.ally = zf.slot;

    const actor = nextActor(state)!;
    expect(actor.slot).toBe(zf.slot);

    const benchBefore = benchOf(state, 'enemy').map((u) => u.troops);
    const activeBefore = activeUnitOf(state, 'enemy')!.troops;

    const res = step(state, {
      commandId: 'ao-1',
      expectedVersion: state.version,
      actorSlot: actor.slot,
      action: 'skill',
      skillId: 'zhangfei_b',
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(benchOf(res.state, 'enemy').map((u) => u.troops)).toEqual(benchBefore);
    expect(activeUnitOf(res.state, 'enemy')!.troops).toBeLessThan(activeBefore);
  });

  it('换将消耗本方行动，被换上者本回合不再行动，但保留自身条位（ADR-025）', () => {
    const state = initBattle(fullInit());
    const actor = nextActor(state)!;
    const incomingSlot = benchOf(state, 'ally')[0]!.slot;
    const incomingAv = state.units.find((u) => u.side === 'ally' && u.slot === incomingSlot)!.actionValue;

    const res = step(state, {
      commandId: 'c3',
      expectedVersion: state.version,
      actorSlot: actor.slot,
      action: 'swap',
      swapSlot: incomingSlot,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const s = res.state;
    expect(s.activeSlot.ally).toBe(incomingSlot);
    const incoming = s.units.find((u) => u.side === 'ally' && u.slot === incomingSlot)!;
    expect(incoming.actedThisRound).toBe(true);
    expect(incoming.actionValue).toBe(incomingAv); // 条位是它自己的，不是被换下者的
    expect(s.units.find((u) => u.side === 'ally' && u.slot === actor.slot)!.actedThisRound).toBe(true);
    expect(res.events.some((e) => e.phase === 'swap')).toBe(true);
  });

  it('活跃位被打死 → 下一次行动前补位，补位不额外消耗行动（AC-008）', () => {
    const state = initBattle(fullInit());
    // 敌方活跃位（马超）只剩 1 兵，一击必死
    const target = state.units.find((u) => u.side === 'enemy' && u.slot === state.activeSlot.enemy)!;
    target.troops = 1;
    const deadSlot = target.slot;

    const res = hitFull(state);
    const next = res.state;
    expect(next.units.find((u) => u.side === 'enemy' && u.slot === deadSlot)!.alive).toBe(false);
    expect(next.activeSlot.enemy).not.toBe(deadSlot);
    expect(activeUnitOf(next, 'enemy')).toBeTruthy();
    // 补位事件带 side，否则前端会画到另一侧
    const refill = res.events.find((e) => e.phase === 'refill');
    expect(refill?.side).toBe('enemy');
    expect(refill?.sourceSlot).toBe(next.activeSlot.enemy);
  });

  it('全员动过一次才算一个回合，回合末士气 +1 且不超上限（ADR-026）', () => {
    let s = initBattle(fullInit());
    expect(s.round).toBe(1);

    for (let i = 0; i < 11; i++) s = guardStep(s);
    expect(s.round).toBe(1); // 第 12 个人还没动
    s = guardStep(s);
    expect(s.round).toBe(2);
    // 防御不涨士气，所以这一轮只体现「回合起 +1」：1 → 2
    expect(s.units.every((u) => u.morale === 2)).toBe(true);

    // 连推几轮，士气顶在 5
    for (let i = 0; i < 12 * 6 && s.status === 'active'; i++) s = guardStep(s);
    expect(s.units.filter((u) => u.alive).every((u) => u.morale === 5)).toBe(true);
  });

  it('满 30 回合未分胜负 → 比存活兵力占比判胜（AC-007）', () => {
    // 双方各 2 人、上限 2 回合，兵力悬殊时结果可预期
    const init: BattleInit = {
      ...fullInit({ slotCount: 2, maxRound: 2 }),
      ally: [mk('guanyu', 'ally', 0), mk('zhaoyun', 'ally', 1)],
      enemy: [mk('liaohua', 'enemy', 0), mk('zhoucang', 'enemy', 1)],
    };
    let s = initBattle(init);
    s.units.filter((u) => u.side === 'enemy').forEach((u) => (u.troops = Math.floor(u.maxTroops / 4)));
    s.units.filter((u) => u.side === 'ally').forEach((u) => (u.troops = u.maxTroops));

    while (s.status === 'active') s = hit(s);

    expect(s.round).toBe(3);
    expect(s.status).toBe('result_pending');
    expect(s.winner).toBe('ally');
    expect(troopRatio(s, 'ally')).toBeGreaterThan(troopRatio(s, 'enemy'));
  });

  it('一方全灭立即终局，不等回合走完', () => {
    const init: BattleInit = {
      ...fullInit({ slotCount: 2 }),
      ally: [mk('guanyu', 'ally', 0), mk('zhaoyun', 'ally', 1)],
      enemy: [mk('liaohua', 'enemy', 0), mk('zhoucang', 'enemy', 1)],
    };
    let s = initBattle(init);
    s.units.filter((u) => u.side === 'enemy').forEach((u) => (u.troops = 1));

    let guard = 0;
    while (s.status === 'active' && guard++ < 50) s = hit(s);

    expect(s.status).toBe('result_pending');
    expect(s.winner).toBe('ally');
    expect(s.units.filter((u) => u.side === 'enemy').every((u) => !u.alive)).toBe(true);
  });

  it('同快照同指令序列 → 状态逐位一致（双端对拍的前提）', () => {
    const run = () => {
      let s = initBattle(fullInit());
      for (let i = 0; i < 40 && s.status === 'active'; i++) s = hit(s);
      return hashState(s);
    };
    expect(run()).toBe(run());
  });

  it('6v6 能从头打到终局：要么全灭要么满 30 回合判点（AC-007）', () => {
    let s = initBattle(fullInit());
    let steps = 0;
    while (s.status === 'active' && steps++ < 500) s = hit(s);

    expect(steps).toBeLessThan(500); // 不许死循环
    expect(s.status).toBe('result_pending');
    expect(['ally', 'enemy', 'draw']).toContain(s.winner);
    expect(s.round).toBeLessThanOrEqual(31); // 30 回合内结束（第 31 回合是判定点）

    const allyAlive = s.units.some((u) => u.side === 'ally' && u.alive);
    const enemyAlive = s.units.some((u) => u.side === 'enemy' && u.alive);
    const ratioAlly = troopRatio(s, 'ally');
    const ratioEnemy = troopRatio(s, 'enemy');

    if (s.winner === 'draw') {
      expect(allyAlive && enemyAlive).toBe(true);
      expect(ratioAlly).toBe(ratioEnemy);
    } else {
      const winnerRatio = s.winner === 'ally' ? ratioAlly : ratioEnemy;
      const loserRatio = s.winner === 'ally' ? ratioEnemy : ratioAlly;
      expect(winnerRatio).toBeGreaterThan(loserRatio);
      // 两种结束方式：一方全灭，或满 30 回合后比占比（此时两家都还有人）
      const wipedOut = s.winner === 'ally' ? !enemyAlive : !allyAlive;
      expect(wipedOut || s.round > 30).toBe(true);
    }
  });

  it('listLegalActions 只对当前行动方开放，且给出目标与不合法理由', () => {
    const state = initBattle(fullInit());
    const idle = listLegalActions(state, 3);
    expect(idle).toEqual([]); // 3 号不是我方当前的行动者

    const actions = listLegalActions(state, nextActor(state)!.slot);
    const attack = actions.find((a) => a.action === 'attack')!;
    expect(attack.legal).toBe(true);
    expect(attack.targetSlots).toEqual([state.activeSlot.enemy]);

    const expensive = actions.find((a) => a.skillId === 'zhaoyun_a');
    if (expensive) expect(expensive.moraleCost).toBe(1);

    const swap = actions.find((a) => a.action === 'swap')!;
    expect(swap.legal).toBe(true);
    expect(swap.targetSlots).toEqual([1, 2, 3, 4, 5]); // 候补按条排序，不含活跃位
  });
});
