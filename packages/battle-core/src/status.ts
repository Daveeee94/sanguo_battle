/**
 * 状态效果、护盾与回合末结算（T-25）
 *
 * 三条口径都来自已签裁决：
 *   ADR-026  DoT 数值**施加时快照**，施法者阵亡后照常结算；护盾取最高不叠加；
 *            回合末按固定顺序结算，顺序不可变
 *   D03      流血状态下治疗效率 -50%（在 turn.ts 读取）
 *   PRD      状态不设必中，命中率 3000–9500
 *
 * 为什么 DoT 要快照：如果每回合现算「施法者当前武力」，那么放完灼烧再把施法者换下场，
 * 这个 DoT 就等于被玩家凭空取消了。快照让「已经挂上的伤害」不可撤销——
 * 这也是它跟直接伤害唯一的区别。
 */

import { absorbByShield } from './formula';
import type {
  ActiveStatus,
  BattlePhase,
  BattleState,
  BattleEvent,
  RuleSet,
  StatusDef,
  StatusEffectRef,
  UnitState,
} from './types';

type Push = (phase: BattlePhase, extra?: Omit<BattleEvent, 'seq' | 'phase'>) => void;

/** 极小的 RNG 接口，避免 status.ts 反向依赖 rng 的具体实现 */
export interface ChanceRoller {
  chanceBp(bp: number): boolean;
}

/** DoT 单层每回合伤害：基数 × 万分比，末尾 floor 一次（HR-03） */
export function dotValueOf(
  def: StatusDef,
  caster: { force: number } | undefined,
  target: { maxTroops: number; troops: number },
): number {
  const pct = Math.max(0, Math.floor(def.dotPct ?? 0));
  if (pct === 0) return 0;

  let base = 0;
  switch (def.dotBase) {
    case 'caster_force':
      base = caster?.force ?? 0;
      break;
    case 'target_max_troops':
      base = target.maxTroops;
      break;
    case 'target_current_troops':
      base = target.troops;
      break;
    default:
      base = 0;
  }
  return Math.floor((base * pct) / 10000);
}

/** 该单位身上的某个状态 */
export function statusOf(unit: UnitState, id: string): ActiveStatus | undefined {
  return unit.statuses.find((s) => s.id === id);
}

/** 震慑：本回合不能行动 */
export function isStunned(unit: UnitState): boolean {
  return unit.statuses.some((s) => s.id === 'stun');
}

/**
 * 嘲讽来源：谁把我拉住了。
 * 返回「条上最靠前的那个嘲讽施加者」——同时被两人嘲讽时打先手那个，规则确定即可。
 */
export function taunterOf(state: BattleState, unit: UnitState): UnitState | undefined {
  const sources = unit.statuses
    .filter((s) => s.id === 'taunt' && s.casterSide && s.casterSide !== unit.side)
    .map((s) => state.units.find((u) => u.side === s.casterSide && u.slot === s.casterSlot && u.alive))
    .filter((u): u is UnitState => Boolean(u));
  return sources[0];
}

/**
 * 施加状态。返回 true 表示这次真的挂上了（命中且未因上限被吞）。
 *
 * 层数与时长：同 id 已存在时**叠层且刷新时长**，层数不超 maxStacks。
 * DoT 快照值随之刷新为本次施法的数值——新的一发覆盖旧的那发，而不是保留更狠的那个，
 * 否则「先放小技能再放大技能」会得到两份收益。
 */
export function applyStatus(
  state: BattleState,
  caster: UnitState,
  target: UnitState,
  ref: StatusEffectRef,
  roll: ChanceRoller,
  push: Push,
): boolean {
  const def = state.init.statuses?.[ref.id];
  // 缺配置就静默跳过：宁可少一个效果，也不能整场崩
  if (!def) return false;
  if (!target.alive) return false;
  if (!roll.chanceBp(ref.chanceBp)) return false;

  const duration = Math.max(1, Math.floor(ref.duration));
  const stacks = Math.max(1, Math.floor(ref.stacks));

  let entry = statusOf(target, def.id);
  if (!entry) {
    entry = { id: def.id, remainingRounds: duration, stacks: 0 };
    target.statuses.push(entry);
  }
  entry.stacks = Math.min(def.maxStacks, entry.stacks + stacks);
  entry.remainingRounds = Math.max(entry.remainingRounds, duration);
  entry.casterSide = caster.side;
  entry.casterSlot = caster.slot;

  if (def.kind === 'dot') {
    const casterInit = state.init[caster.side][caster.slot];
    entry.dotPerRound = dotValueOf(def, casterInit?.stats, target);
  }

  push('status_apply', {
    side: target.side,
    sourceSlot: caster.slot,
    targetSlot: target.slot,
    value: entry.stacks,
    text: `${target.name} 中了【${def.name}】`,
  });
  return true;
}

/**
 * 回合末结算。顺序由 `rules.statusOrder` 固定：灼烧 → 中毒 → 流血 → 回复 → 过期。
 *
 * 为什么顺序不能随便动：结算顺序决定「先扣血还是先到期」，
 * 两端或两个版本一旦不同，同一场战斗的回放就会分叉。
 *
 * @returns 本次结算造成的阵亡者（交给调用方统一判死，避免两处各写一遍）
 */
export function tickStatuses(state: BattleState, rules: RuleSet, push: Push): UnitState[] {
  const died: UnitState[] = [];

  for (const phase of rules.statusOrder) {
    if (phase === 'expire') {
      // 过期放最后：本回合刚挂上的状态至少能生效一次
      for (const u of state.units) {
        if (!u.alive) continue;
        for (const s of [...u.statuses]) {
          s.remainingRounds -= 1;
        }
        u.statuses = u.statuses.filter((s) => {
          if (s.remainingRounds > 0) return true;
          push('status_expire', { side: u.side, targetSlot: u.slot, text: `${u.name} 的【${s.id}】消退` });
          return false;
        });
      }
      continue;
    }

    if (phase !== 'burn' && phase !== 'poison' && phase !== 'bleed') continue;

    for (const u of state.units) {
      if (!u.alive) continue;
      const s = statusOf(u, phase);
      if (!s || !s.dotPerRound) continue;

      const raw = Math.max(rules.damageFloor, s.dotPerRound * Math.max(1, s.stacks));
      const afterShield = absorbByShield(raw, u.shield);
      const absorbed = raw - afterShield.damage;
      u.shield = afterShield.shield;
      if (absorbed > 0) {
        push('shield_absorb', { side: u.side, targetSlot: u.slot, value: absorbed });
      }

      const real = Math.min(u.troops, afterShield.damage);
      u.troops -= real;
      push('dot', { side: u.side, targetSlot: u.slot, value: real, text: `${u.name} 受【${phase}】` });
      if (u.troops <= 0 && u.alive) died.push(u);
    }
  }

  return died;
}

/** 供外部按 id 取状态定义（UI 展示与测试用） */
export function statusDefOf(state: BattleState, id: string): StatusDef | undefined {
  return state.init.statuses?.[id];
}

/** 该单位是否处于「治疗效率减半」的危险状态（D03：流血） */
export function hasBleed(unit: UnitState): boolean {
  return unit.statuses.some((s) => s.id === 'bleed');
}
