/**
 * 配置表 Schema 之二：武将模板（docs/04 §7 配置不入库，docs/01 FR-006）
 *
 * 枚举一律引用 @sanguo/contracts，不在此处重复定义字面量（对应 ADR-022 的单一口径）。
 */

import { z } from 'zod';

import { APTITUDE_GRADE, ARMS, FACTION, RARITY } from '@sanguo/contracts';

/** 五项基础属性：武力 / 统率 / 智力 / 身法 / 兵力 */
export const BaseStatsSchema = z.object({
  force: z.number().int().min(1).max(999),
  command: z.number().int().min(1).max(999),
  intellect: z.number().int().min(1).max(999),
  speed: z.number().int().min(1).max(999),
  troops: z.number().int().min(1).max(999999),
});

/** 成长值：每级增量，允许为 0 但不允许负 */
export const GrowthStatsSchema = z.object({
  force: z.number().int().min(0).max(99),
  command: z.number().int().min(0).max(99),
  intellect: z.number().int().min(0).max(99),
  speed: z.number().int().min(0).max(99),
  troops: z.number().int().min(0).max(9999),
});

export const HeroTemplateSchema = z.object({
  id: z.string().min(1).max(32),
  name: z.string().min(1).max(16),
  rarity: z.enum(RARITY),
  faction: z.enum(FACTION),
  /** 默认兵种；玩家可转兵种，第二适性由重复抽取解锁 */
  arm: z.enum(ARMS),
  role: z.string().min(1).max(16),
  base: BaseStatsSchema,
  growth: GrowthStatsSchema,
  /** 六兵种适性必须齐全，缺一档即视为配置错误（FR-006 / AC-015） */
  aptitude: z.object({
    spear: z.enum(APTITUDE_GRADE),
    cavalry: z.enum(APTITUDE_GRADE),
    bow: z.enum(APTITUDE_GRADE),
    strategy: z.enum(APTITUDE_GRADE),
    siege: z.enum(APTITUDE_GRADE),
    exotic: z.enum(APTITUDE_GRADE),
  }),
  /** 战法槽：普攻 / 主动 A / 主动 B（三槽必填） */
  skillIds: z.array(z.string().min(1)).length(3),
  /** 觉醒技：士气满 5 释放，可缺省 */
  awakenSkillId: z.string().min(1).optional(),
  /** 独有被动：常驻生效，由引擎在指定时机触发，可缺省 */
  traitSkillId: z.string().min(1).optional(),
  bondIds: z.array(z.string().min(1)).default([]),
  /** 获取来源，用于图鉴与校验「每个武将都可达」 */
  source: z.string().min(1).max(32),
});

export type HeroTemplate = z.infer<typeof HeroTemplateSchema>;
export type BaseStats = z.infer<typeof BaseStatsSchema>;

export const HeroTableSchema = z.array(HeroTemplateSchema);
export type HeroTable = z.infer<typeof HeroTableSchema>;
