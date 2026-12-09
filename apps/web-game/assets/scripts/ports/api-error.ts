/**
 * 请求层的唯一错误类型（T-34）
 *
 * 规矩（docs/05 §4 末尾）：**前端不得直接展示 `message` 原文**。
 *   `code` 用来给玩家看文案，`message` 只进开发日志，`traceId` 用来查服务端日志。
 *
 * 所以这里把三样东西分开存，而不是塞成一个字符串——
 * 一旦拼成字符串，就再也分不出「该给玩家看哪句」和「该发给后端查什么」。
 */
import type { ApiErrorCode } from './types';

export class ApiError extends Error {
  readonly code: ApiErrorCode;
  /** 服务端返回或客户端生成的追踪号，报障时唯一有用的东西 */
  readonly traceId: string;
  /** HTTP 状态码；网络层失败时为 0 */
  readonly status: number;
  /** 服务端 `data`（例如 STALE_VERSION 会带最新 version），供上层决策 */
  readonly payload: unknown;

  constructor(params: {
    code: ApiErrorCode;
    message: string;
    traceId: string;
    status: number;
    payload?: unknown;
  }) {
    super(params.message);
    this.name = 'ApiError';
    this.code = params.code;
    this.traceId = params.traceId;
    this.status = params.status;
    this.payload = params.payload;
  }

  /**
   * 能不能重试。
   *
   * `STALE_VERSION` 明确排除：版本落后不是「没成功」，而是「你的前提已经错了」，
   * 重试同一份请求会得到同样的拒绝，正确做法是先拉最新状态再决定。
   */
  get retryable(): boolean {
    if (this.code === 'NETWORK') return true;
    if (this.code === 'STALE_VERSION') return false;
    return this.status >= 500;
  }

  /** 会话失效：需要静默重登 */
  get sessionInvalid(): boolean {
    return this.code === 'UNAUTHENTICATED' || this.code === 'SESSION_REPLACED';
  }

  toString(): string {
    return `ApiError(${this.code}) status=${this.status} trace=${this.traceId} ${this.message}`;
  }
}
