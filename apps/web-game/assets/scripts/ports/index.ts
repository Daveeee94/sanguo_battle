/**
 * 端口层入口（T-34）
 *
 * 装配顺序是固定的：store → http → session → api。
 * 这个顺序本身就是依赖方向：上层永远不知道下层怎么实现，
 * 换掉 fetch（单测）或换掉存储（原生平台）都不用动上面三层。
 */
import { GameApi } from './api';
import { CLIENT_VERSION, DEFAULT_API_BASE_URL } from './config';
import { HttpClient, type FetchLike } from './http';
import { SessionPort } from './session';
import { createBrowserStore, type KeyValueStore } from './storage';

export * from './api';
export * from './api-error';
export * from './config';
export * from './http';
export * from './id';
export * from './session';
export * from './storage';
export * from './types';

export interface Ports {
  http: HttpClient;
  session: SessionPort;
  api: GameApi;
  store: KeyValueStore;
}

export interface CreatePortsOptions {
  baseUrl?: string;
  /** 单测注入；生产不传 */
  fetchImpl?: FetchLike;
  store?: KeyValueStore;
  retryDelayMs?: number;
}

export function createPorts(options: CreatePortsOptions = {}): Ports {
  const store = options.store ?? createBrowserStore();
  const http = new HttpClient({
    baseUrl: options.baseUrl ?? DEFAULT_API_BASE_URL,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.retryDelayMs !== undefined ? { retryDelayMs: options.retryDelayMs } : {}),
  });
  const session = new SessionPort(http, store, CLIENT_VERSION);
  return { http, session, api: new GameApi(http, session), store };
}
