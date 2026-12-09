import { Controller, Get, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AppError } from './app-error';
import { success, failure } from './envelope';
import { AllExceptionsFilter, mapException } from './exception.filter';
import { parseCookie, sessionMiddleware } from './session.middleware';
import { isUlid, ulid } from './ulid';
import { HealthController } from './health.controller';
import { traceMiddleware } from './trace.middleware';

// ---------- 供集成测试用的“会抛错的”控制器 ----------
@Controller('__test')
class ThrowingController {
  @Get('app-error')
  appError(): never {
    throw new AppError('ILLEGAL_ACTION', '非本方回合');
  }

  @Get('unknown')
  unknown(): never {
    throw new Error('数据库连接串泄露风险：should not reach client');
  }
}

@Module({ controllers: [HealthController, ThrowingController] })
class TestModule {}

describe('T-05 · 统一信封', () => {
  it('成功信封字段固定且 ok=true', () => {
    const env = success({ a: 1 }, 'TRACE');
    expect(env).toEqual({ ok: true, code: 'OK', message: '', data: { a: 1 }, traceId: 'TRACE' });
  });

  it('失败信封 data 为 null，ok=false', () => {
    const env = failure('INSUFFICIENT_ASSET', 'TRACE', '军令不足');
    expect(env.ok).toBe(false);
    expect(env.data).toBeNull();
    expect(env.code).toBe('INSUFFICIENT_ASSET');
  });
});

describe('T-05 · 异常映射', () => {
  it('AppError 按其错误码映射状态且不进日志', () => {
    const m = mapException(new AppError('ILLEGAL_ACTION', 'x'), 'T');
    expect(m.status).toBe(422);
    expect(m.body.code).toBe('ILLEGAL_ACTION');
    expect(m.log).toBeNull();
  });

  it('STALE_VERSION 映射 409', () => {
    expect(mapException(new AppError('STALE_VERSION'), 'T').status).toBe(409);
  });

  it('未知异常一律 INTERNAL，且不把原始信息塞进响应', () => {
    const m = mapException(new Error('数据库连接串泄露风险'), 'T');
    expect(m.status).toBe(500);
    expect(m.body.code).toBe('INTERNAL');
    expect(m.body.message).toBe('');
    expect(JSON.stringify(m.body)).not.toContain('泄露');
    expect(m.log).toBeInstanceOf(Error);
  });
});

describe('T-05 · ULID', () => {
  it('生成 26 位且字符合法', () => {
    const id = ulid();
    expect(id).toHaveLength(26);
    expect(isUlid(id)).toBe(true);
  });

  it('同毫秒内多次生成不重复', () => {
    const set = new Set(Array.from({ length: 500 }, () => ulid()));
    expect(set.size).toBe(500);
  });

  it('字典序随时序递增', () => {
    const a = ulid(1_000_000_000_000);
    const b = ulid(2_000_000_000_000);
    expect(a < b).toBe(true);
  });

  it('拒绝非法串', () => {
    expect(isUlid('too-short')).toBe(false);
    expect(isUlid('I'.repeat(26))).toBe(false); // I 不在 Crockford 字符集
  });
});

describe('T-05 · Cookie 与会话解析', () => {
  it('取出指定 Cookie', () => {
    expect(parseCookie('a=1; sid=ABC123; b=2', 'sid')).toBe('ABC123');
  });

  it('无 Cookie 头返回 undefined', () => {
    expect(parseCookie(undefined, 'sid')).toBeUndefined();
  });

  it('空值视为不存在', () => {
    expect(parseCookie('sid=; b=2', 'sid')).toBeUndefined();
  });

  it('后缀相同的键不会误命中', () => {
    expect(parseCookie('xsid=NOPE; sid=YES', 'sid')).toBe('YES');
  });
});

describe('T-05 · 集成：信封、过滤器、中间件串起来', () => {
  let app: INestApplication;
  let base: string;

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [TestModule] }).compile();
    app = mod.createNestApplication({ logger: false });
    app.use(traceMiddleware);
    app.use(sessionMiddleware);
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.listen(0);
    const url = await app.getUrl();
    base = url.replace('[::1]', '127.0.0.1');
  });

  afterAll(async () => {
    await app.close();
  });

  it('健康检查返回成功信封并回写 traceId 头', async () => {
    const res = await fetch(`${base}/healthz`);
    const body = (await res.json()) as { ok: boolean; code: string; traceId: string };
    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.code).toBe('OK');
    expect(res.headers.get('x-trace-id')).toBe(body.traceId);
    expect(isUlid(body.traceId)).toBe(true);
  });

  it('客户端带合法 traceId 时被复用（端到端串联）', async () => {
    const mine = ulid();
    const res = await fetch(`${base}/healthz`, { headers: { 'X-Trace-Id': mine } });
    const body = (await res.json()) as { traceId: string };
    expect(body.traceId).toBe(mine);
  });

  it('业务异常返回 ok=false 且 code 在联合类型内、HTTP 语义正确', async () => {
    const res = await fetch(`${base}/__test/app-error`);
    const body = (await res.json()) as { ok: boolean; code: string; traceId: string };
    expect(res.status).toBe(422);
    expect(body.ok).toBe(false);
    expect(body.code).toBe('ILLEGAL_ACTION');
    expect(isUlid(body.traceId)).toBe(true);
  });

  it('未知异常返回 500 且不泄露内部信息', async () => {
    const res = await fetch(`${base}/__test/unknown`);
    const text = await res.text();
    expect(res.status).toBe(500);
    expect(text).not.toContain('泄露');
    expect(JSON.parse(text).code).toBe('INTERNAL');
  });
});
