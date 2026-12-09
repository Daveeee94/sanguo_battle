/**
 * 配置表 Schema 之三：关卡与掉落（docs/04 §7、FR-002/FR-003）
 */

import { z } from 'zod';

import { ASSET_ID, ARMS } from '@sanguo/contracts';

export const DropSchema = z.object({
  assetId: z.enum(ASSET_ID),
  /** 数量区间，闭区间 */
  min: z.number().int().min(0).max(999999),
  max: z.number().int().min(0).max(999999),
  /** 掉落概率万分比：10000 = 必掉 */
  chance: z.number().int().min(1).max(10000),
}).refine((d) => d.max >= d.min, { message: 'drops.max 必须 >= min' });

export const EnemySlotSchema = z.object({
  heroTemplateId: z.string().min(1),
  level: z.number().int().min(1).max(100),
  /** 覆盖默认兵种；不填则用武将模板的 arm */
  arm: z.enum(ARMS).optional(),
});

/** 单关卡 1–3 波（PRD：关卡以 1–3 波敌方阵容配置） */
export const WaveSchema = z.object({
  enemies: z.array(EnemySlotSchema).min(1).max(6),
});

export const StageSchema = z.object({
  id: z.string().min(1).max(32),
  chapterId: z.string().min(1).max(16),
  /** 州 ID：多个章节可复用同一州资源（PRD 地图四层） */
  regionId: z.string().min(1).max(16),
  name: z.string().min(1).max(16),
  /** 章内序号，用于「第 5 关卡点」判定 */
  order: z.number().int().min(1).max(99),
  kind: z.enum(['story', 'elite']).default('story'),
  waves: z.array(WaveSchema).min(1).max(3),
  /** 军令消耗，对应 01 §5 F11 的主线 6 / 精英 10 */
  staminaCost: z.number().int().min(0).max(60),
  recommendedPower: z.number().int().min(0),
  /** 前置关卡：全部通关才解锁。空数组表示章节首关 */
  unlockAfter: z.array(z.string().min(1)).default([]),
  firstClearRewards: z.array(DropSchema).default([]),
  drops: z.array(DropSchema).default([]),
});

export type Stage = z.infer<typeof StageSchema>;
export const StageTableSchema = z.array(StageSchema);
export type StageTable = z.infer<typeof StageTableSchema>;
