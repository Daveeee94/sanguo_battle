/**
 * 配置包（Content Bundle）与清单
 *
 * 这是「配置不入库」这个决定的落地物（ADR-016）：
 *   content/*.json  → 本 Schema 校验 → 打包成带 contentVersion 的清单 → 服务端与客户端共用
 */

import { z } from 'zod';

import { ARMS, RARITY } from '@sanguo/contracts';

import { HeroTableSchema } from './hero';
import { SkillTableSchema, StatusTableSchema } from './skill';
import { StageTableSchema } from './stage';

/** 六档克制系数（ADR-027：保留 1.4） */
export const COUNTER_COEFFICIENTS = [0.7, 0.8, 1.0, 1.2, 1.4, 1.5] as const;

const CoefficientSchema = z.union([
  z.literal(0.7),
  z.literal(0.8),
  z.literal(1.0),
  z.literal(1.2),
  z.literal(1.4),
  z.literal(1.5),
]);

const ArmRowSchema = z.object({
  spear: CoefficientSchema,
  cavalry: CoefficientSchema,
  bow: CoefficientSchema,
  strategy: CoefficientSchema,
  siege: CoefficientSchema,
  exotic: CoefficientSchema,
});

/** 6×6 克制矩阵，攻方 → 守方。36 格必须齐全（TC-060） */
export const CounterMatrixSchema = z.object({
  spear: ArmRowSchema,
  cavalry: ArmRowSchema,
  bow: ArmRowSchema,
  strategy: ArmRowSchema,
  siege: ArmRowSchema,
  exotic: ArmRowSchema,
});

export type CounterMatrix = z.infer<typeof CounterMatrixSchema>;

export const BondSchema = z.object({
  id: z.string().min(1).max(32),
  name: z.string().min(1).max(16),
  memberHeroIds: z.array(z.string().min(1)).min(2).max(6),
  /** 加成描述，用于编队界面展示；实际数值走 effects */
  bonusText: z.string().min(1).max(32),
});

export type Bond = z.infer<typeof BondSchema>;
export const BondTableSchema = z.array(BondSchema);

export const PoolRateSchema = z.object({
  rarity: z.enum(RARITY),
  /** 万分比，全部档位相加必须为 10000（NFR-010 概率公示） */
  rate: z.number().int().min(0).max(10000),
});

export const PoolSchema = z.object({
  id: z.string().min(1).max(32),
  name: z.string().min(1).max(16),
  /** 抽卡消耗的资产与单价 */
  costAssetId: z.string().min(1),
  costPerPull: z.number().int().min(1),
  rates: z.array(PoolRateSchema).min(1),
  /** 保底抽数，0 表示无保底 */
  pityThreshold: z.number().int().min(0).max(999),
  pityGroupId: z.string().min(1),
  heroIds: z.array(z.string().min(1)).min(1),
});

export type Pool = z.infer<typeof PoolSchema>;
export const PoolTableSchema = z.array(PoolSchema);

/** 图鉴条目：史与演义双轨，各带出处（AC-024 / AC-026 史实引用的数据源） */
export const CodexTrackTextSchema = z.object({
  text: z.string().min(1).max(2000),
  source: z.string().min(1).max(64),
});

export const CodexEntrySchema = z.object({
  entryId: z.string().min(1).max(32),
  heroTemplateId: z.string().min(1).max(32),
  name: z.string().min(1).max(16),
  historical: CodexTrackTextSchema,
  romance: CodexTrackTextSchema,
});

export type CodexEntry = z.infer<typeof CodexEntrySchema>;
export const CodexTableSchema = z.array(CodexEntrySchema);

/** 一个完整配置包。内容侧唯一入口。 */
export const ContentBundleSchema = z.object({
  /** 配置版本，如 `cfg-2026-12-09.1`；服务端与战斗快照都绑它 */
  version: z.string().regex(/^cfg-\d{4}-\d{2}-\d{2}\.\d+$/, 'version 必须形如 cfg-2026-12-09.1'),
  heroes: HeroTableSchema,
  skills: SkillTableSchema,
  statuses: StatusTableSchema,
  stages: StageTableSchema,
  bonds: BondTableSchema,
  pools: PoolTableSchema,
  codex: CodexTableSchema,
  counterMatrix: CounterMatrixSchema,
});

export type ContentBundle = z.infer<typeof ContentBundleSchema>;

/** 打包清单：build 产出，加载时比对版本与哈希 */
export const ContentManifestSchema = z.object({
  contentVersion: z.string(),
  builtAt: z.string(),
  files: z.array(
    z.object({
      path: z.string(),
      sha256: z.string().length(64),
      bytes: z.number().int().min(0),
    }),
  ),
});

export type ContentManifest = z.infer<typeof ContentManifestSchema>;

export const ALL_ARMS = ARMS;
