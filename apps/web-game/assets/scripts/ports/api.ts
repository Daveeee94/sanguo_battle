/**
 * 业务接口（T-34 / T-36）
 *
 * 每个方法对应 `docs/05` 里的一个端点，不做任何业务判断——
 * 「能不能打这一关」「该不该扣军令」是服务端的事，客户端只负责把请求发对。
 *
 * 战斗相关三层（开战 / 指令 / 恢复）都收在这里，而不是散到界面里：
 * 界面只应该关心「点了什么」，不应该知道 `X-Session-Epoch`、
 * `Idempotency-Key` 或 CAS 版本号怎么传。
 */
import type { HttpClient } from './http';
import { newClientId } from './id';
import type { SessionPort } from './session';
import type {
  BattleCommandRequest,
  BattleCommandResponse,
  BattleResumeResponse,
  BattleStartRequest,
  BattleStartResponse,
  BootstrapResponse,
  FormationSaveRequest,
  FormationView,
  GachaAttemptResponse,
  HeroListResponse,
} from './types';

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

  /** GET /v1/heroes —— 名下武将 */
  async heroes(): Promise<HeroListResponse> {
    const { data } = await this.session.withAuth(() =>
      this.http.request<HeroListResponse>('/heroes', { timeoutMs: 20000 }),
    );
    return data;
  }

  /** GET /v1/formations/{index} —— 编队与阵营加成 */
  async formation(index = 0): Promise<FormationView> {
    const { data } = await this.session.withAuth(() =>
      this.http.request<FormationView>(`/formations/${index}`),
    );
    return data;
  }

  /** PUT /v1/formations/{index} —— 保存编队（版本走 CAS） */
  async saveFormation(index: number, body: FormationSaveRequest): Promise<FormationView> {
    const { data } = await this.session.withAuth(() =>
      this.http.request<FormationView>(`/formations/${index}`, { method: 'PUT', body }),
    );
    return data;
  }

  /**
   * POST /v1/acquisitions/{poolId}/attempts —— 招贤。
   *
   * 需要注意**这里会花掉招贤令**，调用方必须是因为玩家明确点了一个写明消耗的按钮，
   * 不能作为「顺手补数据」的副作用（那是偷偷花钱）。
   */
  async recruit(times: 1 | 10, poolId = 'standard'): Promise<GachaAttemptResponse> {
    const { data } = await this.session.withAuth(() =>
      this.http.request<GachaAttemptResponse>(`/acquisitions/${poolId}/attempts`, {
        method: 'POST',
        body: { times },
        idempotencyKey: newClientId('gacha'),
      }),
    );
    return data;
  }

  /**
   * POST /v1/stages/{stageId}/battles —— 开战。
   *
   * `idempotencyKey` 由调用方传入而不是这里生成：双击「出征」时两次点击
   * 必须用**同一个**键才会被服务端合并，各生成一个键等于扣两次军令。
   */
  async startBattle(
    stageId: string,
    body: BattleStartRequest,
    idempotencyKey: string,
  ): Promise<BattleStartResponse> {
    const { data } = await this.session.withAuth(() =>
      this.http.request<BattleStartResponse>(`/stages/${stageId}/battles`, {
        method: 'POST',
        body,
        idempotencyKey,
      }),
    );
    return data;
  }

  /**
   * POST /v1/battles/{battleId}/commands —— 提交一步。
   *
   * 幂等由 `(battleId, commandId)` 保证；`STALE_VERSION` 说明前提已经错了，
   * 重发同一份只会再被拒一次，所以 HTTP 层不做重试（见 `shouldRetry`）。
   */
  async submitCommand(battleId: string, body: BattleCommandRequest): Promise<BattleCommandResponse> {
    const { data } = await this.session.withAuth(() =>
      this.http.request<BattleCommandResponse>(`/battles/${battleId}/commands`, {
        method: 'POST',
        body,
      }),
    );
    return data;
  }

  /** GET /v1/battles/{battleId} —— 断线恢复 / 结算补取 */
  async resumeBattle(battleId: string, lastEventSeq = 0): Promise<BattleResumeResponse> {
    const { data } = await this.session.withAuth(() =>
      this.http.request<BattleResumeResponse>(`/battles/${battleId}?lastEventSeq=${lastEventSeq}`),
    );
    return data;
  }
}
