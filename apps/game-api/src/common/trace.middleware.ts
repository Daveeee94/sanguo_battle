/**
 * traceId 中间件（docs/02 §5.2）
 *
 * 从入口注入 traceId，透传下游；客户端若已带 X-Trace-Id 则复用，便于端到端串联。
 */

import type { NextFunction, Request, Response } from 'express';

import { isUlid, ulid } from './ulid';

const HEADER = 'x-trace-id';

export interface TracedRequest extends Request {
  traceId: string;
}

export function traceMiddleware(req: Request, res: Response, next: NextFunction): void {
  const incoming = req.headers[HEADER];
  const candidate = Array.isArray(incoming) ? incoming[0] : incoming;

  const traceId = candidate && isUlid(candidate) ? candidate : ulid();

  (req as TracedRequest).traceId = traceId;
  res.setHeader('X-Trace-Id', traceId);
  next();
}
