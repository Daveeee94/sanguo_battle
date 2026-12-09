/**
 * CORS 中间件测试（T-36 回归）
 *
 * 用例存在的理由很具体：`Access-Control-Allow-Methods` 曾经漏了 **PUT**，
 * 而「保存编队」用的正是 PUT。表现是：招募（POST）成功、保存编队（PUT）被浏览器拦掉，
 * 客户端只拿到一句 `NETWORK (trace client)`——服务端日志里**一条记录都没有**，
 * 因为它根本没收到请求。
 *
 * 这类 bug 无法在服务端集成测试里发现（那些测试不走预检），只能靠浏览器或这条用例。
 */
import type { NextFunction, Request, Response } from 'express';
import { describe, expect, it } from 'vitest';

import { corsMiddleware, isAllowedOrigin } from './cors.middleware';

interface FakeResponse {
  headers: Record<string, string>;
  statusCode: number;
  ended: boolean;
  setHeader(name: string, value: string): void;
  end(): void;
}

function fakeRes(): FakeResponse {
  return {
    headers: {},
    statusCode: 200,
    ended: false,
    setHeader(name, value) {
      this.headers[name.toLowerCase()] = value;
    },
    end() {
      this.ended = true;
    },
  };
}

function run(method: string, origin: string | undefined): { res: FakeResponse; nextCalled: boolean } {
  const res = fakeRes();
  let nextCalled = false;
  const req = { method, headers: origin === undefined ? {} : { origin } } as unknown as Request;
  corsMiddleware(req, res as unknown as Response, (() => {
    nextCalled = true;
  }) as NextFunction);
  return { res, nextCalled };
}

describe('CORS', () => {
  it('放行 localhost 任意端口（预览端口会变）', () => {
    expect(isAllowedOrigin('http://localhost:7456')).toBe(true);
    expect(isAllowedOrigin('http://127.0.0.1:8080')).toBe(true);
    expect(isAllowedOrigin('https://example.com')).toBe(false);
    expect(isAllowedOrigin(undefined)).toBe(false);
  });

  it('预检回显具体 Origin 并允许带凭证（不能用 *）', () => {
    const { res, nextCalled } = run('OPTIONS', 'http://localhost:7456');
    expect(res.statusCode).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe('http://localhost:7456');
    expect(res.headers['access-control-allow-credentials']).toBe('true');
    // 预检必须就地结束，否则会被 traceId / 会话中间件当成真实请求
    expect(res.ended).toBe(true);
    expect(nextCalled).toBe(false);
  });

  /** 回归点：漏了 PUT 就会让「保存编队」在浏览器里静默失败 */
  it('Allow-Methods 必须包含客户端真正会用的动词（含 PUT）', () => {
    const { res } = run('OPTIONS', 'http://localhost:7456');
    const methods = (res.headers['access-control-allow-methods'] ?? '').split(',');
    for (const m of ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS']) {
      expect(methods).toContain(m);
    }
  });

  it('Allow-Headers 必须包含幂等键与会话代际', () => {
    const { res } = run('OPTIONS', 'http://localhost:7456');
    const headers = (res.headers['access-control-allow-headers'] ?? '').toLowerCase();
    expect(headers).toContain('idempotency-key');
    expect(headers).toContain('x-session-epoch');
  });

  it('非白名单来源不回 CORS 头，但请求继续往下走（由业务层拒绝）', () => {
    const { res, nextCalled } = run('GET', 'https://evil.example.com');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
    expect(nextCalled).toBe(true);
  });
});
