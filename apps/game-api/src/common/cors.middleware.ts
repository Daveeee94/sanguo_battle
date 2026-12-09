/**
 * 开发期 CORS（T-34 前置）
 *
 * 为什么需要它：客户端是 Cocos 的 Web 构建，预览时跑在 `http://localhost:<随机端口>`，
 * 服务端在 `:3001` —— 跨源。没有 CORS 头，浏览器会直接拦掉请求，
 * 而拦掉的那一刻客户端看不到任何业务错误，只有一句 "Failed to fetch"。
 *
 * 为什么不用 `cors` 包：只为回三个头新增一个依赖不划算，且它默认行为
 * （`Access-Control-Allow-Origin: *`）与 Cookie 天然互斥，很容易配出「看着能跨域、
 * 但会话永远 401」的组合。这里手写，规则一眼能读完。
 *
 * 三条硬规则：
 *   1. 带 Cookie 的跨源请求**不允许** `*`，必须回显具体 Origin，并加 `Vary: Origin`
 *   2. `Access-Control-Allow-Credentials: true` 与外显 Origin 必须成对出现
 *   3. 预检（OPTIONS）必须在任何业务中间件之前结束，否则被 traceId/会话逻辑吃掉
 */

import type { NextFunction, Request, Response } from 'express';

/** 显式放行的源；生产环境应只填正式域名（可用 CORS_ORIGINS 覆盖） */
const EXPLICIT_ORIGINS = (process.env.CORS_ORIGINS ?? '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

/** 本机任意端口：Cocos 预览端口会变，写死 7456 迟早踩空 */
const LOCALHOST_RE = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

const ALLOWED_HEADERS = ['content-type', 'x-session-epoch', 'idempotency-key', 'accept', 'x-client-version'];

export function isAllowedOrigin(origin: string | undefined): boolean {
  if (!origin) return false;
  if (EXPLICIT_ORIGINS.includes(origin)) return true;
  return LOCALHOST_RE.test(origin);
}

export function corsMiddleware(req: Request, res: Response, next: NextFunction): void {
  const origin = req.headers.origin;

  if (isAllowedOrigin(origin)) {
    // 回显具体 Origin（不用 *），否则浏览器拒绝带上 Cookie
    res.setHeader('Access-Control-Allow-Origin', origin as string);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', ALLOWED_HEADERS.join(','));
    res.setHeader('Access-Control-Expose-Headers', 'x-trace-id');
    res.setHeader('Access-Control-Max-Age', '600');
  }

  if (req.method === 'OPTIONS') {
    // 预检到此为止：继续往下走会被会话/业务逻辑当成真实请求处理
    res.statusCode = 204;
    res.end();
    return;
  }

  next();
}
