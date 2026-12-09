/**
 * 统一错误码
 *
 * 唯一来源：docs/05-API与通信契约设计.md §4
 * 用字符串联合而非数字（ADR-019）：前端 switch 漏分支会编译期报错。
 */

export const ERROR_CODE = [
  'OK',
  'BAD_REQUEST',
  'UNAUTHENTICATED',
  'SESSION_REPLACED',
  'FORBIDDEN',
  'NOT_FOUND',
  'STALE_VERSION',
  'CONFIG_CHANGED',
  'ILLEGAL_ACTION',
  'INSUFFICIENT_ASSET',
  'LIMIT_REACHED',
  'AI_TIMEOUT',
  'AI_DEGRADED',
  'INTERNAL',
] as const;

export type ErrorCode = (typeof ERROR_CODE)[number];

/** 每个错误码对应的 HTTP 状态，后端异常过滤器与前端重试策略共用 */
export const ERROR_HTTP_STATUS: Record<ErrorCode, number> = {
  OK: 200,
  BAD_REQUEST: 400,
  UNAUTHENTICATED: 401,
  SESSION_REPLACED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  STALE_VERSION: 409,
  CONFIG_CHANGED: 409,
  ILLEGAL_ACTION: 422,
  INSUFFICIENT_ASSET: 422,
  LIMIT_REACHED: 429,
  AI_TIMEOUT: 504,
  AI_DEGRADED: 200,
  INTERNAL: 500,
};

/** 可重试的错误码：网络抖动或服务端瞬时故障才值得重试 */
export const RETRYABLE_ERROR_CODES: readonly ErrorCode[] = [
  'INTERNAL',
  'AI_TIMEOUT',
] as const;

/**
 * 客户端不得展示 message 原文（可能含内部信息），必须按 code 映射文案。
 * 文案在此集中定义，前后端共用同一份。
 */
export const ERROR_MESSAGE_ZH: Record<ErrorCode, string> = {
  OK: '',
  BAD_REQUEST: '请检查填写内容',
  UNAUTHENTICATED: '登录已失效，正在重新登录',
  SESSION_REPLACED: '账号已在别处登录',
  FORBIDDEN: '没有访问权限',
  NOT_FOUND: '内容不存在',
  STALE_VERSION: '状态已更新，正在同步',
  CONFIG_CHANGED: '版本已更新，请重新进入',
  ILLEGAL_ACTION: '这一步现在不能这么做',
  INSUFFICIENT_ASSET: '资源不足',
  LIMIT_REACHED: '今日次数已用完',
  AI_TIMEOUT: '水镜一时语塞，换个问法？',
  AI_DEGRADED: '',
  INTERNAL: '服务异常，请稍后重试',
};

export function isRetryable(code: ErrorCode): boolean {
  return RETRYABLE_ERROR_CODES.includes(code);
}

export function httpStatusOf(code: ErrorCode): number {
  return ERROR_HTTP_STATUS[code];
}
