/**
 * 端口层用到的契约类型（T-34）
 *
 * 为什么这里抄了一份，而不是 `import from '@sanguo/contracts'`：
 *   Cocos 的打包器只认工程内 `assets/` 与 `node_modules` 的解析规则，
 *   workspace 包（`packages/contracts`）既不在依赖里、也没有 tsconfig paths，
 *   编辑器打开时会满屏「找不到模块」。
 *
 * 代价是**会有漂移风险**。所以规矩是：
 *   - 只抄客户端真正用到的字段，不做全量镜像
 *   - `packages/contracts` 是唯一真理源，字段名一旦改，这里必须跟着改
 *   - 每个接口的请求方法写在 `api.ts` 里，与 `docs/05` 的端点表一一对应
 */

export interface Envelope<T> {
  ok: boolean;
  code: string;
  message: string;
  data: T;
  traceId: string;
}

/** 服务端业务错误码（docs/05 §4），外加客户端自造的 NETWORK */
export type ApiErrorCode =
  | 'OK'
  | 'BAD_REQUEST'
  | 'UNAUTHENTICATED'
  | 'SESSION_REPLACED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'STALE_VERSION'
  | 'CONFIG_CHANGED'
  | 'ILLEGAL_ACTION'
  | 'INSUFFICIENT_ASSET'
  | 'LIMIT_REACHED'
  | 'AI_TIMEOUT'
  | 'AI_DEGRADED'
  | 'INTERNAL'
  | 'NETWORK';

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

export interface PlayerSummary {
  id: string;
  nickname: string;
  level: number;
  exp: number;
}

export interface BootstrapResponse {
  player: PlayerSummary;
  wallet: { assetId: string; balance: number }[];
  stageProgress: { currentStageId: string; clearedCount: number };
  entries: { arena: boolean; codex: boolean; assistant: boolean; gacha: boolean };
  contentVersion: string;
}

// ---------------------------------------------------------------- 武将 / 编队

export type Arm = 'spear' | 'cavalry' | 'bow' | 'strategy' | 'siege' | 'exotic';

export interface HeroSummary {
  heroInstanceId: string;
  heroTemplateId: string;
  name: string;
  rarity: string;
  faction: string;
  arm: Arm;
  level: number;
  star: number;
  awaken: number;
  power: number;
}

export interface HeroListResponse {
  items: HeroSummary[];
  total: number;
}

export interface FormationView {
  slots: (string | null)[];
  leaderHeroId: string | null;
  version: number;
  factionBonus: { threshold: number; troopPct: number; actionBarPct: number };
}

export interface FormationSaveRequest {
  slots: (string | null)[];
  leaderHeroId: string | null;
  version: number;
}

export interface GachaAttemptResponse {
  results: { heroTemplateId: string; rarity: string; isNew: boolean }[];
  pity: { counter: number; threshold: number; reset: boolean };
  wallet: WalletItem[];
}

export interface WalletItem {
  assetId: string;
  balance: number;
}

// ---------------------------------------------------------------- 战斗

export type BattleAction = 'attack' | 'defend' | 'skill' | 'awaken' | 'swap';
export type BattleStatus = 'active' | 'result_pending' | 'settled';

/**
 * 一条战斗事件。
 *
 * `side` 不是可选的装饰：槽号在双方之间重号（我方 0 号与敌方 0 号同时存在），
 * 只按 `slot` 找单位会把伤害画到对面那个人身上。
 */
export interface BattleEvent {
  seq: number;
  phase: string;
  side?: 'ally' | 'enemy';
  sourceSlot?: number;
  targetSlot?: number;
  value?: number;
  text?: string;
}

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
  defending: boolean;
  statuses: string[];
}

/**
 * 合法动作。**由服务端用 battle-core 现算**，客户端不重算规则。
 * 双份规则必然漂移，而且「能不能放这个技能」本身是服务端权威的一部分。
 */
export interface BattleLegalAction {
  action: BattleAction;
  skillId?: string;
  label: string;
  moraleCost: number;
  cooldown?: number;
  targetSlots: number[];
  legal: boolean;
  reason?: string;
}

export interface BattleView {
  round: number;
  status: BattleStatus;
  activeSlot: { ally: number; enemy: number };
  units: BattleUnitView[];
  nextActor?: { side: 'ally' | 'enemy'; slot: number };
  legalActions: BattleLegalAction[];
}

export interface BattleSettlementView {
  outcome: 'win' | 'lose' | 'draw';
  stars: number;
  firstClear: boolean;
  drops: { assetId: string; amount: number }[];
}

export interface BattleStartRequest {
  formationIndex: number;
  formationVersion: number;
  configVersion: string;
}

export interface BattleStartResponse {
  battleId: string;
  version: number;
  status: BattleStatus;
  mode: string;
  staminaCost: number;
  staminaBalance: number;
  events: BattleEvent[];
  view: BattleView;
}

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
  nextActor?: { side: 'ally' | 'enemy'; slot: number };
  view: BattleView;
}
