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

/**
 * 战斗单位视图（T-36）
 *
 * 客户端要画血条、士气条、护盾、状态图标，就必须拿到当前兵力。
 * 只给事件流是画不出来的：事件说的是「掉了多少」，而血条需要「剩下多少」。
 */
export interface BattleUnitView {
  side: 'ally' | 'enemy';
  slot: number;
  name: string;
  arm: Arm;
  troops: number;
  maxTroops: number;
  morale: number;
  shield: number;
  alive: boolean;
  /** 本回合处于防御姿态（ADR-029，回合末清除） */
  defending: boolean;
  /** 状态 id 列表（灼烧/中毒/流血/震慑/嘲讽），图标与说明由客户端查表 */
  statuses: string[];
}

/**
 * 当前行动者可用的动作（T-36）
 *
 * 由服务端用 battle-core 的 `listLegalActions` 现算，**不让客户端算**：
 * 规则双份就会漂移，而且「能不能放这个技能」本身就是服务端权威的一部分。
 */
export interface BattleLegalAction {
  action: BattleAction;
  skillId?: string;
  /** 显示名（普攻/防御/换将/技能名），客户端不需要背技能配置 */
  label: string;
  /** 需要消耗的士气，前端据此置灰 */
  moraleCost: number;
  /** 剩余冷却回合；0 或缺失表示可用（ADR-031） */
  cooldown?: number;
  /** 该动作的合法目标槽位（已按技能作用域解析；空数组表示无需选目标） */
  targetSlots: number[];
  legal: boolean;
  /** 不可用原因（skill_cooling / morale_insufficient / no_target …），legal=true 时缺省 */
  reason?: string;
}

/**
 * 战斗画面所需的最小快照（T-36）
 *
 * 刻意不放 `init` 里的技能表与属性：客户端渲染用不到，
 * 下发等于每场多传几十 KB，还泄露了种子之外的推演材料。
 */
export interface BattleView {
  round: number;
  status: BattleStatus;
  /** 双方当前的活跃位槽号 */
  activeSlot: { ally: number; enemy: number };
  units: BattleUnitView[];
  nextActor?: { side: 'ally' | 'enemy'; slot: number };
  legalActions: BattleLegalAction[];
}

export interface BattleStartResponse {
  battleId: string;
  version: number;
  status: BattleStatus;
  mode: BattleMode;
  staminaCost: number;
  staminaBalance: number;
  events: BattleEvent[];
  view: BattleView;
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
  /**
   * 玩家这一步 + 服务端替他走的敌方回合，**按时间顺序拼在一起**。
   * 客户端只需按 seq 顺序播放，不需要知道哪几条是自己触发的。
   */
  events: BattleEvent[];
  nextActor: { side: 'ally' | 'enemy'; slot: number };
  finished: boolean;
  view: BattleView;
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
  view: BattleView;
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
