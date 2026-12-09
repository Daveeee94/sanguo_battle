import { describe, expect, it } from 'vitest';

import { ApiError } from '../assets/scripts/ports/api-error';
import { createPorts } from '../assets/scripts/ports/index';
import { HttpClient, type FetchLike } from '../assets/scripts/ports/http';
import { SessionPort } from '../assets/scripts/ports/session';
import { createMemoryStore } from '../assets/scripts/ports/storage';

interface Reply {
  status?: number;
  body?: unknown;
  /** 模拟网络层抛错（断网、DNS、CORS 被拦） */
  throws?: unknown;
}

interface RecordedCall {
  url: string;
  init: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    credentials?: string;
  };
}

/** 假 fetch：按顺序消费预设响应，并记录每次调用的 URL 与请求头 */
function fakeFetch(replies: Reply[]): { impl: FetchLike; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const queue = [...replies];
  const impl: FetchLike = async (url, init) => {
    calls.push({ url, init: (init ?? {}) as RecordedCall['init'] });
    const reply = queue.shift();
    if (!reply) throw new Error('fakeFetch 没有更多预设响应了');
    if (reply.throws) throw reply.throws;
    const status = reply.status ?? 200;
    return {
      status,
      ok: status < 400,
      json: async () => reply.body,
      headers: { get: () => null },
    };
  };
  return { impl, calls };
}

function ok(data: unknown, traceId = 'trace-ok') {
  return { status: 200, body: { ok: true, code: 'OK', message: '', data, traceId } };
}

function fail(code: string, status: number, traceId = 'trace-fail', data: unknown = null) {
  return { status, body: { ok: false, code, message: '内部细节不该给玩家看', data, traceId } };
}

function makeClient(responses: Reply[], overrides: { maxRetries?: number } = {}) {
  const { impl, calls } = fakeFetch(responses);
  const client = new HttpClient({
    baseUrl: 'http://localhost:3001/v1',
    fetchImpl: impl,
    retryDelayMs: 0,
    ...(overrides.maxRetries !== undefined ? { maxRetries: overrides.maxRetries } : {}),
  });
  return { client, calls };
}

describe('T-34 · http 请求层', () => {
  it('成功时拆掉信封，只把 data 交给上层', async () => {
    const { client, calls } = makeClient([ok({ playerId: 'p1' })]);
    const res = await client.request<{ playerId: string }>('/player/bootstrap');

    expect(res.data.playerId).toBe('p1');
    expect(res.traceId).toBe('trace-ok');
    expect(calls[0]!.url).toBe('http://localhost:3001/v1/player/bootstrap');
    // 会话靠 Cookie，没 credentials 服务端拿不到 sid
    expect(calls[0]!.init.credentials).toBe('include');
  });

  it('会话代际以 x-session-epoch 头注入；未登录时不带', async () => {
    const { client, calls } = makeClient([ok({}), ok({})]);
    await client.request('/player/bootstrap');
    expect(calls[0]!.init.headers?.['x-session-epoch']).toBeUndefined();

    client.setEpoch(7);
    await client.request('/player/bootstrap');
    expect(calls[1]!.init.headers?.['x-session-epoch']).toBe('7');
  });

  it('幂等键写进请求头', async () => {
    const { client, calls } = makeClient([ok({})]);
    await client.request('/stages/ch1_01/battles', { method: 'POST', body: {}, idempotencyKey: 'idem-1' });
    expect(calls[0]!.init.headers?.['idempotency-key']).toBe('idem-1');
  });

  it('业务失败抛 ApiError：code / traceId / status 三样分开带上', async () => {
    const { client } = makeClient([fail('INSUFFICIENT_ASSET', 422, 'trace-xyz')]);

    await expect(client.request('/x', { method: 'POST', idempotencyKey: 'k' })).rejects.toMatchObject({
      code: 'INSUFFICIENT_ASSET',
      traceId: 'trace-xyz',
      status: 422,
    });
  });

  it('响应不是 JSON（例如网关的 HTML 502）不假装成功', async () => {
    // maxRetries: 0 —— 这里要验的是「怎么报错」，不是「重试几次」
    const { client } = makeClient([{ status: 502, body: undefined }], { maxRetries: 0 });
    const err = await client.request('/x').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe('INTERNAL');
    expect((err as ApiError).status).toBe(502);
  });

  it('GET 遇网络错误会重试，最多 2 次后放弃（共 3 次请求）', async () => {
    const boom = new Error('Failed to fetch');
    const { client, calls } = makeClient(
      [{ throws: boom }, { throws: boom }, { throws: boom }],
      { maxRetries: 2 },
    );

    await expect(client.request('/x')).rejects.toMatchObject({ code: 'NETWORK' });
    expect(calls).toHaveLength(3);
  });

  it('POST 没有幂等键时不重试——重发可能扣两次军令', async () => {
    const { client, calls } = makeClient([{ throws: new Error('boom') }]);
    await expect(client.request('/x', { method: 'POST', body: {} })).rejects.toMatchObject({ code: 'NETWORK' });
    expect(calls).toHaveLength(1);
  });

  it('POST 带幂等键时允许重试', async () => {
    const { client, calls } = makeClient([{ throws: new Error('boom') }, ok({})], { maxRetries: 2 });
    await client.request('/x', { method: 'POST', body: {}, idempotencyKey: 'k1' });
    expect(calls).toHaveLength(2);
  });

  it('5xx 重试，4xx 不重试', async () => {
    const server = makeClient([fail('INTERNAL', 500), ok({})], { maxRetries: 2 });
    await server.client.request('/x');
    expect(server.calls).toHaveLength(2);

    const client4xx = makeClient([fail('BAD_REQUEST', 400)], { maxRetries: 2 });
    await expect(client4xx.client.request('/x')).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(client4xx.calls).toHaveLength(1);
  });

  it('STALE_VERSION（409）永不重试：前提已错，重发只会再被拒', async () => {
    const { client, calls } = makeClient(
      [fail('STALE_VERSION', 409, 'trace-stale', { version: 12 }), ok({})],
      { maxRetries: 2 },
    );

    const err = await client.request('/battles/b1/commands', { method: 'POST', body: {}, idempotencyKey: 'k' }).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe('STALE_VERSION');
    // 但要能把服务端给的最新版本透出来，上层据此重取
    expect((err as ApiError).payload).toEqual({ version: 12 });
    expect(calls).toHaveLength(1);
  });
});

describe('T-34 · 会话与存储', () => {
  it('游客登录后落盘 epoch，并把 deviceId 保持稳定', async () => {
    const store = createMemoryStore();
    const { impl } = fakeFetch([
      ok({ accountId: 'a1', playerId: 'p1', sessionEpoch: 3, guideStep: 0, contentVersion: 'cfg-1' }),
    ]);
    const http = new HttpClient({ baseUrl: 'http://x/v1', fetchImpl: impl, retryDelayMs: 0 });
    const session = new SessionPort(http, store, '1.0.0-test');

    const snap = await session.login();
    expect(snap.playerId).toBe('p1');
    expect(http.currentEpoch).toBe(3);
    expect(store.get('sessionEpoch')).toBe('3');

    const device = store.get('deviceId');
    expect(device).toBeTruthy();
    // 新实例（重启游戏）用同一台设备的 id，否则会换号、进度看起来「没了」
    const again = new SessionPort(new HttpClient({ baseUrl: 'http://x/v1', fetchImpl: impl }), store, '1.0.0-test');
    expect(again.deviceId()).toBe(device);
  });

  it('并发 ensure() 只发一次登录请求', async () => {
    const store = createMemoryStore();
    const { impl, calls } = fakeFetch([
      ok({ accountId: 'a1', playerId: 'p1', sessionEpoch: 1, guideStep: 0, contentVersion: 'cfg-1' }),
    ]);
    const http = new HttpClient({ baseUrl: 'http://x/v1', fetchImpl: impl, retryDelayMs: 0 });
    const session = new SessionPort(http, store, '1.0.0-test');

    const [a, b] = await Promise.all([session.ensure(), session.ensure()]);
    expect(a.playerId).toBe(b.playerId);
    expect(calls).toHaveLength(1);
  });

  it('withAuth 撞到 UNAUTHENTICATED 时静默重登一次并重放请求', async () => {
    const store = createMemoryStore();
    const { impl, calls } = fakeFetch([
      ok({ accountId: 'a1', playerId: 'p1', sessionEpoch: 1, guideStep: 0, contentVersion: 'cfg-1' }),
      fail('UNAUTHENTICATED', 401),
      ok({ accountId: 'a1', playerId: 'p1', sessionEpoch: 2, guideStep: 0, contentVersion: 'cfg-1' }),
      ok({ player: { id: 'p1', nickname: '主公', level: 1, exp: 0 } }),
    ]);
    const http = new HttpClient({ baseUrl: 'http://x/v1', fetchImpl: impl, retryDelayMs: 0 });
    const session = new SessionPort(http, store, '1.0.0-test');
    await session.ensure();

    const result = await session.withAuth(() => http.request<{ player: { level: number } }>('/player/bootstrap'));
    expect(result.data.player.level).toBe(1);
    // 登录 → bootstrap 失败 → 重登 → bootstrap 成功
    expect(calls).toHaveLength(4);
    expect(http.currentEpoch).toBe(2);
  });

  it('withAuth 只重登一次：重登后仍失效就抛出，避免死循环', async () => {
    const store = createMemoryStore();
    const { impl, calls } = fakeFetch([
      ok({ accountId: 'a1', playerId: 'p1', sessionEpoch: 1, guideStep: 0, contentVersion: 'cfg-1' }),
      fail('UNAUTHENTICATED', 401),
      ok({ accountId: 'a1', playerId: 'p1', sessionEpoch: 2, guideStep: 0, contentVersion: 'cfg-1' }),
      fail('UNAUTHENTICATED', 401),
    ]);
    const http = new HttpClient({ baseUrl: 'http://x/v1', fetchImpl: impl, retryDelayMs: 0 });
    const session = new SessionPort(http, store, '1.0.0-test');
    await session.ensure();

    await expect(session.withAuth(() => http.request('/player/bootstrap'))).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
    expect(calls).toHaveLength(4);
  });

  it('createPorts 装配后能直接登录（存储与 fetch 都可注入）', async () => {
    const { impl, calls } = fakeFetch([
      ok({ accountId: 'a1', playerId: 'p1', sessionEpoch: 1, guideStep: 0, contentVersion: 'cfg-1' }),
    ]);
    const ports = createPorts({ baseUrl: 'http://x/v1', fetchImpl: impl, store: createMemoryStore(), retryDelayMs: 0 });

    const snap = await ports.session.ensure();
    expect(snap.accountId).toBe('a1');
    const body = JSON.parse(calls[0]!.init.body as string);
    expect(body.clientVersion).toBe('0.1.0-demo');
    expect(body.deviceId).toMatch(/^dev-/);
  });
});
