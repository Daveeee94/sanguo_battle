/**
 * 业务枚举字典
 *
 * 唯一来源：docs/04-数据模型与存储设计.md §5
 * 规矩：枚举值是「数据」不是「字段名」，一律 snake_case；字段名才随层变化（API camelCase / DB snake_case，ADR-018）。
 * 三处必须同字面：本文件、docs/04 §5、docs/05 接口示例。
 */

export const ACCOUNT_KIND = ['guest', 'bound'] as const;
export type AccountKind = (typeof ACCOUNT_KIND)[number];

export const BATTLE_MODE = ['story', 'elite', 'arena', 'guide'] as const;
export type BattleMode = (typeof BATTLE_MODE)[number];

export const BATTLE_STATUS = ['active', 'result_pending', 'settled', 'expired'] as const;
export type BattleStatus = (typeof BATTLE_STATUS)[number];

/** 终态：不再接受任何指令 */
export const BATTLE_TERMINAL_STATUS: readonly BattleStatus[] = ['settled', 'expired'] as const;

export const BATTLE_OUTCOME = ['win', 'lose', 'draw'] as const;
export type BattleOutcome = (typeof BATTLE_OUTCOME)[number];

export const ASSET_ID = [
  'gold',
  'yuanbao',
  'stamina',
  'recruit_ticket',
  'subdue_kit',
  'hero_soul',
  'merit',
] as const;
export type AssetId = (typeof ASSET_ID)[number];

export const LEDGER_REASON = [
  'battle_cost',
  'gacha',
  'first_clear',
  'growth',
  'refund',
] as const;
export type LedgerReason = (typeof LEDGER_REASON)[number];

export const CODEX_TRACK = ['historical', 'romance'] as const;
export type CodexTrack = (typeof CODEX_TRACK)[number];

export const OUTBOX_STATUS = ['pending', 'dispatched', 'failed'] as const;
export type OutboxStatus = (typeof OUTBOX_STATUS)[number];

/** 战斗指令动作，见 docs/05 §3.3 */
export const BATTLE_ACTION = ['attack', 'skill', 'awaken', 'defend', 'swap'] as const;
export type BattleAction = (typeof BATTLE_ACTION)[number];

/** 养成操作，见 docs/05 §3.6 */
export const GROWTH_OP = ['level_up', 'breakthrough', 'awaken', 'preview'] as const;
export type GrowthOp = (typeof GROWTH_OP)[number];

export const ARMS = ['spear', 'cavalry', 'bow', 'strategy', 'siege', 'exotic'] as const;
export type Arm = (typeof ARMS)[number];

export const FACTION = ['wei', 'shu', 'wu', 'qun', 'yi'] as const;
export type Faction = (typeof FACTION)[number];

export const APTITUDE_GRADE = ['S', 'A', 'B', 'C'] as const;
export type AptitudeGrade = (typeof APTITUDE_GRADE)[number];

export const RARITY = ['R', 'SR', 'SSR', 'UR', 'SP'] as const;
export type Rarity = (typeof RARITY)[number];
