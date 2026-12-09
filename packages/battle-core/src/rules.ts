/**
 * 规则常量（T-20）
 *
 * 全部来自已签字裁决，不是拍的：
 *   ADR-025 行动条与作用域（12 人条、召唤物不入条）
 *   ADR-026 回合定义、士气、护盾取最高、双倒、30 回合百分比
 *   ADR-027 六档克制、暴击只乘一次、治疗按施法者最大兵力、末尾取整一次、伤害下限 1
 *   ADR-029 防御 = 本回合受到伤害 -30%
 *   ADR-030 暴击触发率 10%
 *
 * **改这里等于改规则**：必须同步 docs/00 加 ADR，并在 07 补回归用例。
 */

import type { RuleSet, SkillDef } from './types';

export const DEFAULT_RULES: RuleSet = {
  slotCount: 6,
  maxRound: 30,

  // 士气：回合起各 +1，上限 5（ADR-026：压回合而非压行动）
  moraleMax: 5,
  moralePerRound: 1,
  basicAttackMorale: 1,

  // 暴击：只乘一次（ADR-027）。乘两次会得到 2.25 倍，让"堆暴击"成为唯一解
  critMultiplierBp: 15000,

  // 暴击率 10%（ADR-030）。期望增益约 5%，不盖过克制（1.5）与适性（1.0 vs 0.75）的差异
  critRateBp: 1000,

  // 防御 = 本回合受到伤害 -30%（ADR-029，人类 2026-12-09 拍板：不用护盾方案）
  defendDamageDownBp: 3000,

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

/**
 * 普攻：不进配置表，由核心内建。
 *
 * 为什么不让每名武将的技能列表里带一遍普攻：普攻是**规则**不是内容，
 * 101 名武将各写一份只会写出 101 种「普攻」。`content/skills.json` 里的
 * `atk_basic` 保留给前端文案与图鉴展示，数值必须与本常量同源
 * （由 `content-pipeline verify` 交叉校验）。
 */
export const BASIC_ATTACK: SkillDef = {
  id: 'basic',
  name: '普攻',
  kind: 'physical',
  target: 'active',
  moraleCost: MORALE_COST.basic,
  maxUses: 0,
  power: 10000,
  hits: 1,
};

/** 流血状态下治疗效率减半（D03 裁决：治疗受流血影响） */
export const BLEED_HEAL_EFFICIENCY_BP = 5000;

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
