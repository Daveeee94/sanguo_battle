/**
 * 业务接口（T-34）
 *
 * 每个方法对应 `docs/05` 里的一个端点，不做任何业务判断——
 * 「能不能打这一关」「该不该扣军令」是服务端的事，客户端只负责把请求发对。
 *
 * 目前只接了 Boot 阶段需要的两个：会话与主城摘要。
 * 战斗四个接口（开战/指令/恢复/回放）留到 T-36，因为那时才知道表现层要什么形状的数据。
 */
import type { HttpClient } from './http';
import type { SessionPort } from './session';
import type { BootstrapResponse } from './types';

export class GameApi {
  constructor(
    private readonly http: HttpClient,
    private readonly session: SessionPort,
  ) {}

  /** GET /v1/player/bootstrap —— 主城摘要 */
  async bootstrap(): Promise<BootstrapResponse> {
    const { data } = await this.session.withAuth(() => this.http.request<BootstrapResponse>('/player/bootstrap'));
    return data;
  }
}
