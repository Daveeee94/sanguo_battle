/**
 * 规则常量（T-20）
 *
 * 全部来自已签字裁决，不是拍的：
 *   ADR-025 行动条与作用域（12 人条、召唤物不入条）
 *   ADR-026 回合定义、士气、护盾取最高、双倒、30 回合百分比
 *   ADR-027 六档克制、暴击只乘一次、治疗按施法者最大兵力、末尾取整一次、伤害下限 1
 *
 * **改这里等于改规则**：必须同步 docs/00 加 ADR，并在 07 补回归用例。
 */

import type { RuleSet } from './types';

export const DEFAULT_RULES: RuleSet = {
  slotCount: 6,
  maxRound: 30,

  // 士气：回合起各 +1，上限 5（ADR-026：压回合而非压行动）
  moraleMax: 5,
  moralePerRound: 1,
  basicAttackMorale: 1,

  // 暴击：只乘一次（ADR-027）。乘两次会得到 2.25 倍，让"堆暴击"成为唯一解
  critMultiplierBp: 15000,

  // 伤害下限 1：防"减伤叠加后归零"导致的无敌坦克（ADR-027）
  damageFloor: 1,

  // 随机浮动 ±5%
  varianceMinBp: 9500,
  varianceMaxBp: 10500,

  shieldMode: 'highest',

  // 回合末结算顺序，不可变，保证可复现（PRD 第 5 章）
  statusOrder: ['burn', 'poison', 'bleed', 'regen', 'expire'],
};

/** 士气消耗：主动 A 1、主动 B 2、觉醒 5（满） */
export const MORALE_COST = {
  basic: 0,
  activeA: 1,
  activeB: 2,
  awaken: 5,
} as const;

/** 适性档位 → 属性发挥万分比（PRD：S/A/B/C = 100/92/84/75%） */
export const APTITUDE_RATE_BP = {
  S: 10000,
  A: 9200,
  B: 8400,
  C: 7500,
} as const;

/** 减伤公式的固定分母：减伤 = 统率 / (统率 + 800)（PRD） */
export const DEFENSE_CONSTANT = 800;

/** 阵营羁绊阈值（AC-016：5 人档替换 3 人档，不叠加） */
export const FACTION_BONUS = {
  threshold3: { count: 3, troopBp: 800, actionBarBp: 0 },
  threshold5: { count: 5, troopBp: 1500, actionBarBp: 500 },
} as const;

/** 组装规则：允许快照覆盖，用于版本化与灰度 */
export function resolveRules(override?: Partial<RuleSet>): RuleSet {
  return override ? { ...DEFAULT_RULES, ...override } : DEFAULT_RULES;
}
