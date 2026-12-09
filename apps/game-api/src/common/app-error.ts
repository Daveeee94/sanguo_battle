/**
 * 业务异常
 *
 * 抛这个类的异常会被 AllExceptionsFilter 映射成对应 HTTP 状态与错误码；
 * 抛其它异常一律按 INTERNAL 处理，且不把堆栈返回客户端。
 */

import type { ErrorCode } from '@sanguo/contracts';

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly details: unknown;

  constructor(code: ErrorCode, message = '', details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.details = details;
  }
}

/** 便捷构造：参数错误 */
export const badRequest = (message = '', details?: unknown) =>
  new AppError('BAD_REQUEST', message, details);

/** 便捷构造：动作不合法 */
export const illegalAction = (message = '') => new AppError('ILLEGAL_ACTION', message);

/** 便捷构造：资源不足 */
export const insufficientAsset = (message = '') =>
  new AppError('INSUFFICIENT_ASSET', message);

/** 便捷构造：版本落后 */
export const staleVersion = (message = '', details?: unknown) =>
  new AppError('STALE_VERSION', message, details);
