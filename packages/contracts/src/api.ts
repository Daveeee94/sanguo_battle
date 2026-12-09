/**
 * API 传输对象
 *
 * 唯一来源：docs/05-API与通信契约设计.md
 * 字段一律 camelCase（ADR-018）；枚举值一律 snake_case（见 enums.ts）。
 */

import type {
  AptitudeGrade,
  Arm,
  AssetId,
  BattleAction,
  BattleMode,
  BattleOutcome,
  BattleStatus,
  CodexTrack,
  Faction,
  GrowthOp,
  Rarity,
} from './enums';
import type { ErrorCode } from './error-code';

/** 统一响应信封 —— 所有接口共用，无一例外 */
export interface Envelope<T> {
  ok: boolean;
  code: ErrorCode;
  message: string;
  data: T;
  traceId: string;
}

/** 分页响应载荷 */
export interface Paged<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

// ---------- 会话与主城 ----------

export interface GuestSessionRequest {
  deviceId: string;
  clientVersion: string;
}

export interface GuestSessionResponse {
  accountId: string;
  playerId: string;
  sessionEpoch: number;
  guideStep: number;
  contentVersion: string;
}

export interface WalletItem {
  assetId: AssetId;
  balance: number;
}

export interface PlayerSummary {
  id: string;
  nickname: string;
  level: number;
  exp: number;
}

export interface BootstrapResponse {
  player: PlayerSummary;
  wallet: WalletItem[];
  stageProgress: { currentStageId: string; clearedCount: number };
  entries: { arena: boolean; codex: boolean; assistant: boolean; gacha: boolean };
  contentVersion: string;
}

// ---------- 地图与开战 ----------

export interface StageNode {
  stageId: string;
  unlocked: boolean;
  stars: number;
  firstClear: boolean;
  lockReason?: string;
}

export interface Chapter {
  chapterId: string;
  regionId: string;
  title: string;
  nodes: StageNode[];
}

export interface BattleStartRequest {
  formationIndex: number;
  formationVersion: number;
  configVersion: string;
}

export interface BattleEvent {
  seq: number;
  phase: string;
  /**
   * 槽号在双方之间重号（我方 0 号与敌方 0 号同时存在），
   * 所以事件必须带 side，否则前端会把伤害画到错误的人身上。
   */
  side?: 'ally' | 'enemy';
  sourceSlot?: number;
  targetSlot?: number;
  value?: number;
  text?: string;
}

export interface BattleStartResponse {
  battleId: string;
  version: number;
  status: BattleStatus;
  mode: BattleMode;
  staminaCost: number;
  staminaBalance: number;
  events: BattleEvent[];
}

// ---------- 战斗指令 ----------

export interface BattleCommandRequest {
  commandId: string;
  expectedVersion: number;
  actorSlot: number;
  action: BattleAction;
  skillId?: string;
  targetSlots?: number[];
  swapSlot?: number;
}

export interface BattleCommandResponse {
  version: number;
  stateHash: string;
  events: BattleEvent[];
  nextActor: { side: 'ally' | 'enemy'; slot: number };
  finished: boolean;
}

export interface BattleResumeResponse {
  battleId: string;
  status: BattleStatus;
  version: number;
  stateHash: string;
  events: BattleEvent[];
  settlement: BattleSettlementView | null;
  settling?: boolean;
  /** 断线重连后「现在轮到谁」——没有它客户端只能让玩家盲猜 */
  nextActor?: { side: 'ally' | 'enemy'; slot: number };
}

export interface BattleSettlementView {
  outcome: BattleOutcome;
  stars: number;
  firstClear: boolean;
  drops: { assetId: AssetId; amount: number }[];
}

// ---------- 武将与编队 ----------

export interface HeroSummary {
  heroInstanceId: string;
  heroTemplateId: string;
  name: string;
  rarity: Rarity;
  faction: Faction;
  arm: Arm;
  level: number;
  star: number;
  awaken: number;
  power: number;
  armsAptitude: Record<Arm, AptitudeGrade>;
}

export interface FormationSaveRequest {
  slots: (string | null)[];
  leaderHeroId: string | null;
  version: number;
}

export interface FormationSaveResponse {
  version: number;
  bonds: { bondId: string; name: string; active: boolean; bonus: string }[];
  factionCount: Record<Faction, number>;
  factionBonus: { threshold: number; troopPct: number; actionBarPct: number };
}

// ---------- 招募与养成 ----------

export interface GachaAttemptRequest {
  times: number;
  priceVersion: string;
}

export interface GachaResult {
  heroTemplateId: string;
  rarity: Rarity;
  isNew: boolean;
}

export interface GachaAttemptResponse {
  results: GachaResult[];
  pity: { counter: number; threshold: number; reset: boolean };
  souls: { assetId: AssetId; amount: number }[];
  wallet: WalletItem[];
}

export interface GrowthRequest {
  op: GrowthOp;
  previewVersion: number;
  times?: number;
}

export interface GrowthResponse {
  hero: { level: number; star: number; awaken: number };
  cost: { assetId: AssetId; amount: number }[];
  before: Record<string, number>;
  after: Record<string, number>;
}

// ---------- 演武 ----------

export interface ArenaCandidate {
  playerId: string;
  snapshotId: string;
  power: number;
  rating: number;
  isBuiltin: boolean;
}

export interface ArenaRankingItem {
  rank: number;
  playerId: string;
  nickname: string;
  rating: number;
  merit: number;
}

// ---------- 图鉴 ----------

export interface CodexTrackView {
  unlocked: boolean;
  text: string | null;
  source: string;
}

export interface CodexEntryView {
  entryId: string;
  tracks: Record<CodexTrack, CodexTrackView>;
  bonds: { bondId: string; name: string }[];
}

// ---------- 水镜（SSE） ----------

export interface AssistantMessageRequest {
  messageId: string;
  conversationId: string;
  question: string;
  personalize: boolean;
}

export interface AssistantUsage {
  inputTokens: number;
  outputTokens: number;
  costMicros: number;
  degraded: boolean;
}

export type AssistantSseEvent =
  | { event: 'start'; data: { messageId: string; intent: string; degraded: boolean } }
  | { event: 'delta'; data: { text: string } }
  | { event: 'citation'; data: { source: string; chapter: string; entryId: string } }
  | { event: 'done'; data: AssistantUsage }
  | { event: 'error'; data: { code: ErrorCode; message: string; retryable: boolean } };
