/**
 * 会话中间件（docs/05 §1、FR-001）
 *
 * 只做「解析与挂载」，不做鉴权判定：
 *   - 从 Cookie 取 sid
 *   - 从请求头取 X-Session-Epoch
 *   - 挂到 req.session 上，供后续守卫与业务使用
 *
 * 真正的代际校验（比对 account.session_epoch）在 T-10 账号模块里做，
 * 因为那需要访问数据库，而中间件不应持有仓储依赖。
 */

import type { NextFunction, Request, Response } from 'express';

export interface SessionContext {
  sid?: string;
  epoch?: number;
}

export interface SessionedRequest extends Request {
  session?: SessionContext;
}

export const SESSION_COOKIE = 'sid';
export const EPOCH_HEADER = 'x-session-epoch';

/** 极简 Cookie 解析：只取第一个同名值，够用且不引依赖 */
export function parseCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key !== name) continue;
    const raw = part.slice(idx + 1).trim();
    return raw === '' ? undefined : decodeURIComponent(raw);
  }
  return undefined;
}

export function sessionMiddleware(req: Request, _res: Response, next: NextFunction): void {
  const sid = parseCookie(req.headers.cookie, SESSION_COOKIE);

  const rawEpoch = req.headers[EPOCH_HEADER];
  const epochStr = Array.isArray(rawEpoch) ? rawEpoch[0] : rawEpoch;
  const epoch = epochStr !== undefined ? Number(epochStr) : undefined;

  const ctx: SessionContext = {};
  if (sid !== undefined) ctx.sid = sid;
  if (epoch !== undefined && Number.isInteger(epoch) && epoch > 0) ctx.epoch = epoch;

  (req as SessionedRequest).session = ctx;
  next();
}
