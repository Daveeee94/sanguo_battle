/**
 * 配置表 Schema 之二：技能与状态（docs/04 §7、PRD 第 5 章）
 *
 * 设计要点：效果节点走白名单，不允许脚本字符串。
 * 这样「新增同类武将」只需组合已有节点，不必改代码（PRD 内容生产要求）。
 */

import { z } from 'zod';

/** 目标范围，与 ADR-025 裁定的三种取法一一对应 */
export const TargetScopeSchema = z.enum([
  'self',
  'active', // 对方活跃位
  'back_row', // 对方候补队首
  'adjacent', // 行动条上紧邻
  'all_enemy', // 对方全员（含候补）
  'all_ally',
]);

export const SkillKindSchema = z.enum(['physical', 'strategic', 'heal', 'buff']);

/** 效果节点白名单：新增机制必须新增节点类型，不允许自由脚本 */
export const EffectNodeSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('damage'),
    /** 威力万分比：180% 写作 18000 */
    power: z.number().int().min(1000).max(50000),
    hits: z.number().int().min(1).max(3).default(1),
  }),
  z.object({
    type: z.literal('heal'),
    /** 治疗基数按施法者最大兵力的万分比（ADR-027） */
    power: z.number().int().min(500).max(10000),
  }),
  z.object({
    type: z.literal('status'),
    statusId: z.string().min(1),
    /** 命中率万分比，下限 3000 上限 9500（PRD：不设必中） */
    chance: z.number().int().min(3000).max(9500),
    duration: z.number().int().min(1).max(3),
    stacks: z.number().int().min(1).max(3).default(1),
  }),
  z.object({
    type: z.literal('shield'),
    /** 值为施法者最大兵力的万分比 */
    power: z.number().int().min(500).max(10000),
    duration: z.number().int().min(1).max(2),
  }),
  z.object({
    type: z.literal('morale_delta'),
    amount: z.number().int().min(-5).max(5),
  }),
  z.object({
    type: z.literal('self_damage_taken_up'),
    /** 万分比，如吕布「受到伤害 +20%」= 2000 */
    pct: z.number().int().min(0).max(5000),
    duration: z.number().int().min(1).max(3),
  }),
]);

export const SkillSchema = z.object({
  id: z.string().min(1).max(32),
  name: z.string().min(1).max(16),
  kind: SkillKindSchema,
  target: TargetScopeSchema,
  /** 士气消耗：0 = 普攻，1 = 主动 A，2 = 主动 B，5 = 觉醒 */
  moraleCost: z.number().int().min(0).max(5),
  /**
   * 每场可用次数；0 表示不限（普攻、被动，以及改用冷却制的主动技）。
   * 觉醒仍用次数制（每场 1 次），不必与冷却混用。
   */
  maxUses: z.number().int().min(0).max(9),
  /**
   * 冷却回合数（ADR-031）。主动技用冷却制后 maxUses 置 0。
   * 口径：施放当回合末开始计，N 表示第 N+1 回合起可用。
   */
  cooldown: z.number().int().min(0).max(9).optional(),
  effects: z.array(EffectNodeSchema).min(1).max(4),
});

export type Skill = z.infer<typeof SkillSchema>;
export type EffectNode = z.infer<typeof EffectNodeSchema>;

export const SkillTableSchema = z.array(SkillSchema);
export type SkillTable = z.infer<typeof SkillTableSchema>;

/** 状态定义：与 PRD 状态表对齐（灼烧/中毒/流血/震慑/混乱/嘲讽/护盾/增益） */
export const StatusDefSchema = z.object({
  id: z.string().min(1).max(32),
  name: z.string().min(1).max(16),
  kind: z.enum(['dot', 'control', 'buff', 'debuff']),
  duration: z.number().int().min(1).max(3),
  /** 可叠加层数；1 表示不可叠加（护盾另按「取最高」处理，ADR-026） */
  maxStacks: z.number().int().min(1).max(3),
  /** DoT 的伤害基数口径：施法者武力 / 目标最大兵力 / 固定百分比 */
  dotBase: z.enum(['caster_force', 'target_max_troops', 'target_current_troops']).optional(),
  /** 万分比，DoT 每回合扣除比例 */
  dotPct: z.number().int().min(0).max(10000).optional(),
});

export type StatusDef = z.infer<typeof StatusDefSchema>;
export const StatusTableSchema = z.array(StatusDefSchema);
