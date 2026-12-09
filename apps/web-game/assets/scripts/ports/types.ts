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
