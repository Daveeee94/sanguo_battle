/**
 * HTTP 请求层（T-34）—— docs/05 §5「契约硬化」要求的那一层
 *
 * 它只做四件事，每件都有明确理由：
 *
 * 1. **统一拆信封**。所有响应都是 `{ok, code, message, data, traceId}`，
 *    调用方永远拿到 `data` 或一个 `ApiError`，不需要每处都写 `if (res.ok)`。
 *
 * 2. **注入 `X-Session-Epoch`**。服务端用它做会话代际校验（异地登录踢下线）。
 *    漏掉这个头，所有需要会话的接口都会返回 UNAUTHENTICATED——
 *    而错误信息只会说「缺少会话代际」，看起来像 Cookie 的问题。
 *
 * 3. **把 traceId 打进日志**。服务端日志按 traceId 检索，客户端不记就等于放弃排查能力。
 *    成功也记一条：玩家报「刚才那一下没反应」时，只有这条日志能定位是哪次请求。
 *
 * 4. **只在该重试的时候重试**。见 `shouldRetry`。
 *
 * 不依赖任何 DOM / cc 类型：`fetch` 与 `AbortController` 都从 globalThis 取鸭子类型，
 * 这样同一份代码能在浏览器、Cocos Web 构建和 node 单测里跑。
 */
import { ApiError } from './api-error';
import type { Envelope } from './types';

export interface FetchResponse {
  readonly status: number;
  readonly ok: boolean;
  json(): Promise<unknown>;
  headers?: { get(name: string): string | null };
}

export interface FetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  /** Cookie 会话必须带上，否则服务端拿不到 sid */
  credentials?: string;
  signal?: unknown;
}

export type FetchLike = (url: string, init?: FetchInit) => Promise<FetchResponse>;

interface AbortLike {
  signal: unknown;
  abort(): void;
}

interface TimerHost {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(id: unknown): void;
}

function host(): TimerHost & { AbortController?: new () => AbortLike; fetch?: FetchLike } {
  return globalThis as unknown as TimerHost & { AbortController?: new () => AbortLike; fetch?: FetchLike };
}

export interface HttpClientOptions {
  /** 例如 http://localhost:3001/v1 */
  baseUrl: string;
  /** 单测注入假实现；不传则用全局 fetch */
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  maxRetries?: number;
  /** 退避基数，指数增长；单测里设 0 让测试瞬间跑完 */
  retryDelayMs?: number;
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  /** 创建类 POST 必填；同键 24h 内返回首次响应 */
  idempotencyKey?: string;
  /** 默认 true；登录接口本身不需要会话 */
  auth?: boolean;
  timeoutMs?: number;
}

export interface ApiResult<T> {
  data: T;
  traceId: string;
}

const DEFAULT_TIMEOUT_MS = 15000;
const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_RETRY_DELAY_MS = 200;

export class HttpClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: FetchLike | undefined;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly retryDelayMs: number;
  private epoch: number | null = null;

  constructor(options: HttpClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.fetchImpl = options.fetchImpl;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
  }

  /** 登录成功后由 SessionPort 写入；null 表示「还没登录」 */
  setEpoch(epoch: number | null): void {
    this.epoch = epoch;
  }

  get currentEpoch(): number | null {
    return this.epoch;
  }

  async request<T>(path: string, options: RequestOptions = {}): Promise<ApiResult<T>> {
    const method = options.method ?? 'GET';
    let lastError: ApiError | null = null;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      try {
        return await this.send<T>(path, method, options);
      } catch (e) {
        const error = e instanceof ApiError ? e : new ApiError({
          code: 'INTERNAL',
          message: String(e),
          traceId: 'client',
          status: 0,
        });
        lastError = error;

        if (attempt >= this.maxRetries || !this.shouldRetry(error, method, options)) {
          throw error;
        }
        await this.sleep(this.retryDelayMs * Math.pow(2, attempt));
      }
    }

    throw lastError ?? new ApiError({ code: 'INTERNAL', message: 'unreachable', traceId: 'client', status: 0 });
  }

  /**
   * 什么情况下才重试。
   *
   * 两个条件缺一不可：
   *   - 错误本身可重试（网络 / 5xx，且**排除 STALE_VERSION**）
   *   - 这次请求重发是安全的：GET 天然安全；POST 必须有幂等键，
   *     否则「网络抖动」会变成「扣了两次军令」。
   */
  private shouldRetry(error: ApiError, method: string, options: RequestOptions): boolean {
    if (!error.retryable) return false;
    if (method === 'GET') return true;
    return options.idempotencyKey !== undefined;
  }

  private async send<T>(path: string, method: string, options: RequestOptions): Promise<ApiResult<T>> {
    const fetchImpl = this.fetchImpl ?? host().fetch;
    if (!fetchImpl) {
      throw new ApiError({ code: 'NETWORK', message: '当前环境没有 fetch', traceId: 'client', status: 0 });
    }

    const url = `${this.baseUrl}${path}`;
    const headers: Record<string, string> = { accept: 'application/json' };

    if (options.body !== undefined) headers['content-type'] = 'application/json';
    if (options.auth !== false && this.epoch !== null) headers['x-session-epoch'] = String(this.epoch);
    if (options.idempotencyKey !== undefined) headers['idempotency-key'] = options.idempotencyKey;

    const controller = host().AbortController ? new (host().AbortController as new () => AbortLike)() : null;
    const timeoutMs = options.timeoutMs ?? this.timeoutMs;
    let timer: unknown = null;
    if (controller) {
      timer = host().setTimeout(() => controller.abort(), timeoutMs);
    }

    let response: FetchResponse;
    try {
      response = await fetchImpl(url, {
        method,
        headers,
        credentials: 'include',
        ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
        ...(controller ? { signal: controller.signal } : {}),
      });
    } catch (e) {
      const aborted = controller !== null && (e as { name?: string })?.name === 'AbortError';
      throw new ApiError({
        code: 'NETWORK',
        message: aborted ? `请求超时（${timeoutMs}ms）` : `网络不可达：${String(e)}`,
        traceId: 'client',
        status: 0,
      });
    } finally {
      if (timer !== null) host().clearTimeout(timer);
    }

    const body = await this.readJson(response);
    const headerTrace = response.headers?.get?.('x-trace-id') ?? undefined;

    if (body === null) {
      // 非 JSON（例如网关返回的 HTML 502 页）：不能假装成功，也不能把 HTML 丢给上层
      throw new ApiError({
        code: response.status >= 500 ? 'INTERNAL' : 'NETWORK',
        message: `响应不是合法 JSON（HTTP ${response.status}）`,
        traceId: headerTrace ?? 'no-trace',
        status: response.status,
      });
    }

    const envelope = body as Envelope<T>;
    const traceId = envelope.traceId || headerTrace || 'no-trace';

    if (!response.ok || envelope.ok !== true) {
      const code = (envelope.code as ApiError['code']) ?? 'INTERNAL';
      // 关键：成功也记、失败更记 —— traceId 是唯一能和后端日志对上号的东西
      console.info(`[api] ${method} ${path} → ${code} trace=${traceId}`);
      throw new ApiError({
        code,
        message: envelope.message ?? '',
        traceId,
        status: response.status,
        payload: envelope.data ?? null,
      });
    }

    console.info(`[api] ${method} ${path} → OK trace=${traceId}`);
    return { data: envelope.data as T, traceId };
  }

  private async readJson(response: FetchResponse): Promise<unknown | null> {
    try {
      const parsed: unknown = await response.json();
      // undefined / 字符串 / 数组都视为「不是信封」：网关的 HTML 错误页
      // 经常能被 json() 解析成字符串或直接返回 undefined，交给上层当成功会炸得莫名其妙
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  private sleep(ms: number): Promise<void> {
    if (ms <= 0) return Promise.resolve();
    return new Promise((resolve) => host().setTimeout(resolve, ms));
  }
}
