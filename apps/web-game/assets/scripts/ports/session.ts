/**
 * 会话（T-34）
 *
 * 会话由两部分组成，缺一不可：
 *   - `sid`：HttpOnly Cookie，服务端下发，JS 读不到（这是对的，避免 XSS 偷会话）
 *   - `sessionEpoch`：必须由客户端每次请求带在 `X-Session-Epoch` 头上
 *
 * 「游客登录」是幂等的：同一个 deviceId 永远返回同一个账号。
 * 所以 deviceId 必须持久化——丢了就等于换号，玩家会发现自己「进度没了」。
 */
import { ApiError } from './api-error';
import type { HttpClient } from './http';
import type { KeyValueStore } from './storage';
import type { GuestSessionResponse } from './types';

const KEY_DEVICE = 'deviceId';
const KEY_EPOCH = 'sessionEpoch';
const KEY_PLAYER = 'playerId';

export interface SessionSnapshot {
  accountId: string;
  playerId: string;
  epoch: number;
  contentVersion: string;
  /** 建立会话那次请求的 traceId，展示在 Boot 页便于对日志 */
  traceId: string;
}

function randomId(prefix: string): string {
  // 不追求密码学强度：deviceId 只需要「同一台设备稳定」，不需要不可猜
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}-${Date.now().toString(36)}-${rand}`;
}

export class SessionPort {
  private snapshot: SessionSnapshot | null = null;
  /** 并发去重：两个页面同时要会话时，只允许发一次登录请求 */
  private inflight: Promise<SessionSnapshot> | null = null;

  constructor(
    private readonly http: HttpClient,
    private readonly store: KeyValueStore,
    private readonly clientVersion: string,
  ) {
    const cachedEpoch = Number(this.store.get(KEY_EPOCH) ?? '');
    if (Number.isInteger(cachedEpoch) && cachedEpoch > 0) {
      // 冷启动先把上次的代际装上：这样「直接调 bootstrap」也不会漏头
      this.http.setEpoch(cachedEpoch);
    }
  }

  get current(): SessionSnapshot | null {
    return this.snapshot;
  }

  /** 稳定的设备标识；首次调用时生成并落盘 */
  deviceId(): string {
    const existing = this.store.get(KEY_DEVICE);
    if (existing) return existing;
    const created = randomId('dev');
    this.store.set(KEY_DEVICE, created);
    return created;
  }

  /** 游客登录（不做并发去重，供「账号已在别处登录」时的强制重登使用） */
  async login(): Promise<SessionSnapshot> {
    const { data, traceId } = await this.http.request<GuestSessionResponse>('/sessions/guest', {
      method: 'POST',
      auth: false,
      body: { deviceId: this.deviceId(), clientVersion: this.clientVersion },
    });

    const snapshot: SessionSnapshot = {
      accountId: data.accountId,
      playerId: data.playerId,
      epoch: data.sessionEpoch,
      contentVersion: data.contentVersion,
      traceId,
    };

    this.snapshot = snapshot;
    this.http.setEpoch(snapshot.epoch);
    this.store.set(KEY_EPOCH, String(snapshot.epoch));
    this.store.set(KEY_PLAYER, snapshot.playerId);
    return snapshot;
  }

  /** 保证有会话：已有则直接返回，正在登录则复用同一个 Promise */
  async ensure(): Promise<SessionSnapshot> {
    if (this.snapshot) return this.snapshot;
    if (this.inflight) return this.inflight;

    this.inflight = this.login().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  /**
   * 带会话执行一次请求；会话失效时**静默重登一次**（docs/05 §6）。
   *
   * 只重登一次：如果重登后仍然失效，说明不是代际过期，而是别的问题
   * （比如 Cookie 根本没生效）。无限重试会把一个配置错误变成死循环。
   */
  async withAuth<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (!(e instanceof ApiError) || !e.sessionInvalid) throw e;
      console.warn(`[session] 会话失效（${e.code} trace=${e.traceId}），静默重登`);
      this.snapshot = null;
      await this.login();
      return fn();
    }
  }
}
