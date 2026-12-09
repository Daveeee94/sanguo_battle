/**
 * 伤害与治疗流水线（T-23，ADR-027）
 *
 * 顺序固定，不可调换：
 *   基础(武力/智力 × 威力) → 加成(兵法+兵符+羁绊) → 适性 → 克制
 *   → 减伤(统率或智力) → 暴击 → 随机浮动 → 增减伤 → floor
 *
 * 三个"必须"：
 *   1. 全程整数，**只在最后 floor 一次**（中间取整会累积误差，两端必不同）
 *   2. 暴击**只乘一次**（乘两次是 2.25 倍，会让堆暴击成为唯一解）
 *   3. 同类减伤**乘算**，且有下限 1（加算会推出无敌坦克）
 *
 * 中间量用 BigInt：连续乘几个万分比会超过 Number 安全整数范围。
 * 这不是过早优化，而是正确性前提。
 */

import { DEFENSE_CONSTANT } from './rules';
import type { Arm, RuleSet, SkillDef } from './types';

export interface DamageContext {
  attacker: {
    force: number;
    intellect: number;
  };
  defender: {
    command: number;
    intellect: number;
    /** 护盾先抵扣，用于展示；计算伤害时传 0 */
    shield?: number;
  };
  skill: Pick<SkillDef, 'kind' | 'power'>;
  attackerArm: Arm;
  defenderArm: Arm;
  counterMatrix: Record<Arm, Record<Arm, number>>;
  /** 适性发挥万分比（10000/9200/8400/7500） */
  aptitudeBp: number;
  /** 兵法加成万分比 */
  tacticBp?: number;
  /** 兵符加成万分比 */
  tallyBp?: number;
  /** 羁绊兵力加成万分比 */
  factionTroopBp?: number;
  /** 暴击倍率：15000 或 10000 */
  critBp: number;
  /** 随机浮动：9500–10500 */
  varianceBp: number;
  /** 受击减伤万分比（已乘算合并后的等效值，见 combineDownBp） */
  damageTakenDownBp?: number;
  /** 受击增伤万分比 */
  damageTakenUpBp?: number;
  rules: RuleSet;
}

const BP = 10000n;

/** 把多个乘算减伤合并成一个等效万分比：∏(1 - x_i) */
export function combineDownBp(list: number[]): number {
  if (list.length === 0) return 0;
  let remain = BP;
  for (const bp of list) {
    remain = (remain * (BP - BigInt(clampBp(bp)))) / BP;
  }
  const down = BP - remain;
  return Number(down < 0n ? 0n : down);
}

/** 仅用于「减伤/增伤/效率」这类天然 ≤100% 的比例 */
function clampBp(bp: number): number {
  if (bp < 0) return 0;
  if (bp > 10000) return 10000;
  return Math.floor(bp);
}

/** 用于威力/适性/克制/暴击/浮动/加成这类可以 >100% 的万分比 */
function posBp(bp: number): number {
  if (!Number.isFinite(bp) || bp < 0) return 0;
  return Math.floor(bp);
}

/** 单一减伤：统率或智力 / (值 + 800) → 转成万分比 */
export function defenseReductionBp(defenseValue: number, rules: RuleSet): number {
  void rules;
  const v = Math.max(0, Math.floor(defenseValue));
  // 减伤 = v/(v+800)，等价于 (1 - 800/(v+800))
  const remain = (BigInt(DEFENSE_CONSTANT) * BP) / BigInt(v + DEFENSE_CONSTANT);
  return Number(BP - remain);
}

/**
 * 物理/谋略伤害。返回整数，不小于 rules.damageFloor。
 */
export function computeDamage(ctx: DamageContext): number {
  const isStrategic = ctx.skill.kind === 'strategic';
  const atkStat = isStrategic ? ctx.attacker.intellect : ctx.attacker.force;
  const defStat = isStrategic ? ctx.defender.intellect : ctx.defender.command;

  const bonusBp = 10000 + clampBp(ctx.tacticBp ?? 0) + clampBp(ctx.tallyBp ?? 0) + clampBp(ctx.factionTroopBp ?? 0);
  const counterBp = Math.round(ctx.counterMatrix[ctx.attackerArm][ctx.defenderArm] * 10000);

  // 减伤项：800/(def+800)，用乘法表达以保持整数
  const defRemainBp = Number((BigInt(DEFENSE_CONSTANT) * BP) / BigInt(Math.max(0, Math.floor(defStat)) + DEFENSE_CONSTANT));

  const downBp = clampBp(ctx.damageTakenDownBp ?? 0);
  const upBp = clampBp(ctx.damageTakenUpBp ?? 0);

  // 分子分母各自累积，最后一次除法
  let num = BigInt(Math.max(0, Math.floor(atkStat)));
  num = num * BigInt(posBp(ctx.skill.power));
  num = num * BigInt(posBp(bonusBp));
  num = num * BigInt(posBp(ctx.aptitudeBp));
  num = num * BigInt(posBp(counterBp));
  num = num * BigInt(defRemainBp);
  num = num * BigInt(posBp(ctx.critBp));
  num = num * BigInt(posBp(ctx.varianceBp));
  // BP 是 BigInt，这里先算数值再转，避免 BigInt 与 number 混算
  num = num * BigInt(10000 - downBp);
  num = num * BigInt(10000 + upBp);

  // 分母：5 个万分比 + 1 个万分比(减伤) + 1 个万分比(增伤)
  let den = BP;
  den = den * BP; // bonus
  den = den * BP; // aptitude
  den = den * BP; // counter
  den = den * BP; // crit
  den = den * BP; // variance
  den = den * BP; // down
  den = den * BP; // up
  // 注意：defRemainBp 已是万分比，已在分子中；power 是万分比
  den = den * BP; // power

  const raw = num / den;
  const value = Number(raw);
  return value < ctx.rules.damageFloor ? ctx.rules.damageFloor : value;
}

/**
 * 治疗量：按**施法者最大兵力**的固定百分比，不吃暴击（ADR-027）。
 * 受治疗效率影响（如流血 -50%）。
 */
export function computeHeal(casterMaxTroops: number, powerBp: number, healEfficiencyBp = 10000): number {
  const num = BigInt(Math.max(0, Math.floor(casterMaxTroops))) * BigInt(posBp(powerBp)) * BigInt(clampBp(healEfficiencyBp));
  const den = BP * BP;
  return Number(num / den);
}

/** 护盾叠加规则：取最高值，不累加（ADR-026） */
export function applyShield(current: number, incoming: number): number {
  return Math.max(current, incoming);
}

/** 护盾先抵扣伤害，返回剩余伤害与剩余护盾 */
export function absorbByShield(damage: number, shield: number): { damage: number; shield: number } {
  if (shield <= 0) return { damage, shield: 0 };
  if (shield >= damage) return { damage: 0, shield: shield - damage };
  return { damage: damage - shield, shield: 0 };
}
