/**
 * 统一响应信封（docs/05 §1）
 *
 * 规矩：
 *   - 成功 ok=true, code='OK'
 *   - 失败 ok=false, code 取 ErrorCode 联合类型
 *   - message 只进开发日志，不直接展示给玩家（客户端按 code 映射文案）
 */

import type { Envelope } from '@sanguo/contracts';
import type { ErrorCode } from '@sanguo/contracts';

export function success<T>(data: T, traceId: string): Envelope<T> {
  return { ok: true, code: 'OK', message: '', data, traceId };
}

export function failure(
  code: ErrorCode,
  traceId: string,
  message = '',
): Envelope<null> {
  return { ok: false, code, message, data: null, traceId };
}
