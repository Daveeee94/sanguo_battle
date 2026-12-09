/**
 * 战斗初始化与行动条（T-22）
 *
 * 目标：把 BattleInit 快照转成可推演的 BattleState。
 *
 * 三个关键决定（都有出处，不是拍的）：
 *   1. 行动条是**全局 12 条**，不是每方一条（ADR-025 轮换制）
 *   2. 一个「回合」= 条上每个活人都行动过一次；身法只决定**条上先后**，
 *      不决定**行动次数**——这是「轮换制」与「CTB 式速度条」的分水岭。
 *      若身法决定次数，先手队会在 30 回合里多打好几轮，等于把平衡交给初始速度。
 *   3. 同身法时我方优先（PvE）；演武由种子决定，不在 init 里处理
 *
 * 行动值换算：actionValue = 1_000_000 / 身法，身法高者值小、先手。
 * 用整数除法而非倒数，保证两端逐位一致（HR-03）。
 */

import { resolveRules } from './rules';
import type { BattleInit, BattleState, CombatantInit, Side, UnitState } from './types';

export const ACTION_UNIT = 1_000_000;

export function actionValueOf(speed: number): number {
  const s = Math.max(1, Math.floor(speed));
  return Math.floor(ACTION_UNIT / s);
}

function toUnit(c: CombatantInit, side: Side, slot: number): UnitState {
  const skillUsesLeft: Record<string, number> = {};
  for (const id of c.skillIds) {
    const def = c.skills[id];
    if (def) skillUsesLeft[id] = def.maxUses;
  }
  if (c.awakenSkillId && c.skills[c.awakenSkillId]) {
    skillUsesLeft[c.awakenSkillId] = 1;
  }

  return {
    instanceId: c.instanceId,
    side,
    slot,
    name: c.name,
    arm: c.arm,
    troops: c.stats.troops,
    maxTroops: c.stats.troops,
    alive: c.stats.troops > 0,
    morale: 0,
    skillUsesLeft,
    skillCooldown: {},
    shield: 0,
    damageTakenDownBp: 0,
    damageTakenUpBp: 0,
    speed: Math.max(1, Math.floor(c.stats.speed)),
    actionValue: actionValueOf(c.stats.speed),
    statuses: [],
    defending: false,
    actedThisRound: false,
  };
}

export function initBattle(init: BattleInit): BattleState {
  const rules = resolveRules(init.rules);

  if (init.ally.length !== rules.slotCount || init.enemy.length !== rules.slotCount) {
    throw new Error(`双方必须各 ${rules.slotCount} 人，实际 ${init.ally.length} / ${init.enemy.length}`);
  }

  const units: UnitState[] = [
    ...init.ally.map((c, i) => toUnit(c, 'ally', i)),
    ...init.enemy.map((c, i) => toUnit(c, 'enemy', i)),
  ];

  // ADR-026「士气回合起 +1」：第 1 回合的「起」发生在开战瞬间，
  // 因此初始士气就是 1，而不是 0。AC-010 写「回合结束 +1」是同一时点的另一种描述。
  const startMorale = Math.min(rules.moraleMax, rules.moralePerRound);
  for (const u of units) u.morale = startMorale;

  // 每方活跃位：本方行动值最小者（先手单位即为首发）
  const firstOf = (side: Side): number => {
    const own = units.filter((u) => u.side === side);
    return own.reduce((best, u) => (compareBar(u, best) < 0 ? u : best), own[0]!).slot;
  };

  return {
    battleId: init.battleId,
    round: 1,
    version: 0,
    status: 'active',
    activeSlot: { ally: firstOf('ally'), enemy: firstOf('enemy') },
    units,
    rngCursor: 0,
    eventSeq: 0,
    init,
  };
}

/**
 * 行动条排序：行动值升序；同值时我方优先，再按槽位。
 *
 * 同一比较器同时用于「谁先出手」和「相邻是谁」，避免两处排序规则漂移。
 */
export function compareBar(a: UnitState, b: UnitState): number {
  if (a.actionValue !== b.actionValue) return a.actionValue - b.actionValue;
  if (a.side !== b.side) return a.side === 'ally' ? -1 : 1;
  return a.slot - b.slot;
}

/** 条上顺序（只含活人），用于 UI 展示未来出手序与判定「相邻」 */
export function barOrder(state: BattleState): UnitState[] {
  return state.units.filter((u) => u.alive).sort(compareBar);
}

/**
 * 下一个行动者：活人里行动值最小、且**本回合还没动过**的人。
 *
 * 返回 null 有两种含义，调用方必须先判活人再判 null：
 *   - 全员阵亡 → 终局
 *   - 本回合每人都动过了 → 该换回合了
 */
export function nextActor(state: BattleState): UnitState | null {
  const pending = state.units.filter((u) => u.alive && !u.actedThisRound);
  if (pending.length === 0) return null;
  return pending.reduce((best, u) => (compareBar(u, best) < 0 ? u : best), pending[0]!);
}

/** 该方当前活跃位单位（活跃位空着时返回 undefined，说明该补位了） */
export function activeUnitOf(state: BattleState, side: Side): UnitState | undefined {
  return state.units.find((u) => u.side === side && u.slot === state.activeSlot[side] && u.alive);
}

/** 该方候补（按行动值升序，第一个即「候补队首」= 后排） */
export function benchOf(state: BattleState, side: Side): UnitState[] {
  return state.units
    .filter((u) => u.side === side && u.alive && u.slot !== state.activeSlot[side])
    .sort(compareBar);
}

/**
 * 补位（AC-008）：活跃位阵亡后由候补队首顶上，**补位本身不消耗行动**。
 *
 * 「上场者按自身行动条位置插入」的实现口径：拿补位者与阵亡者的条位比较——
 *   - 补位者在阵亡者之前（条位已过）→ 本回合不能再动
 *   - 补位者在阵亡者之后（条位未到）→ 本回合还能动
 * 这样「插入」就不是一句空话：换上来一个身法 92 的人，他不会凭空比全场先手。
 *
 * @returns 补位后的活跃位槽号；无人可补则返回 null（该方全灭）
 */
export function refillActive(state: BattleState, side: Side): number | null {
  const deadSlot = state.activeSlot[side];
  const dead = state.units.find((u) => u.side === side && u.slot === deadSlot);
  const candidate = benchOf(state, side)[0];
  if (!candidate) return null;

  if (dead && compareBar(candidate, dead) < 0) {
    candidate.actedThisRound = true;
  }
  state.activeSlot[side] = candidate.slot;
  return candidate.slot;
}

/** 双方存活兵力占比（万分比），30 回合判定用（AC-007） */
export function troopRatio(state: BattleState, side: Side): number {
  const own = state.units.filter((u) => u.side === side);
  const alive = own.reduce((s, u) => s + Math.max(0, u.troops), 0);
  const max = own.reduce((s, u) => s + u.maxTroops, 0);
  return max === 0 ? 0 : Math.floor((alive * 10000) / max);
}

/** 取该单位的开战快照（属性、技能定义、羁绊加成都从这里回查） */
export function initOf(state: BattleState, unit: UnitState): CombatantInit {
  const list = unit.side === 'ally' ? state.init.ally : state.init.enemy;
  const found = list[unit.slot];
  if (!found) throw new Error(`快照缺失：${unit.side}[${unit.slot}]`);
  return found;
}
