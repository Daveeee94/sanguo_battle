/**
 * 账号与会话（T-10，FR-001 / AC-001 / AC-002）
 *
 * 会话模型：sid = accountId（不透明 ULID），配 X-Session-Epoch 做代际校验。
 * 代际不一致即 SESSION_REPLACED —— 这就是 FR-001「旧端写入失效」的落点。
 */

import type { PrismaClient } from '@prisma/client';

import type { BootstrapResponse, GuestSessionResponse } from '@sanguo/contracts';
import type { ConfigStore } from '@sanguo/config-schema';

import { AppError } from '../../common/app-error';
import { ulid } from '../../common/ulid';
import type { WalletService } from '../wallet/wallet.service';

export interface CreateGuestInput {
  deviceId: string;
  clientVersion: string;
}

export class AccountService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly wallet: WalletService,
    private readonly config: ConfigStore,
  ) {}

  /**
   * 游客登录。同 deviceId 重复调用返回同一账号（docs/05 §3.1 幂等要求）。
   * 首次创建时：账号 + 玩家 + 7 个钱包在同一事务内落地，避免半成品存档。
   */
  async createGuestSession(input: CreateGuestInput): Promise<GuestSessionResponse> {
    const deviceId = input.deviceId.trim();
    if (!deviceId) throw new AppError('BAD_REQUEST', 'deviceId 必填');

    const existing = await this.prisma.account.findUnique({ where: { deviceId } });
    if (existing && !existing.deletedAt) {
      const player = await this.prisma.player.findUnique({ where: { accountId: existing.id } });
      if (player) {
        // 幂等返回：不新建、不改 epoch
        await this.prisma.account.update({
          where: { id: existing.id },
          data: { lastLoginAt: new Date() },
        });
        // 演示账号每次登录都补资源（ADR-033）：否则打过几场就再也出不了征
        await this.wallet.ensureDemoFloor(player.id);
        return {
          accountId: existing.id,
          playerId: player.id,
          sessionEpoch: existing.sessionEpoch,
          guideStep: player.guideStep,
          contentVersion: this.config.version,
        };
      }
    }

    const accountId = ulid();
    const playerId = ulid();

    await this.prisma.$transaction(async (tx) => {
      await tx.account.create({
        data: { id: accountId, kind: 'guest', deviceId, sessionEpoch: 1 },
      });
      await tx.player.create({
        data: { id: playerId, accountId, nickname: '主公', level: 1, guideStep: 0 },
      });
      await this.wallet.ensureWallets(playerId, tx as unknown as PrismaClient);
      // 建号即补演示资源（ADR-033）：新号要能凑齐 6 人打完一整场
      await this.wallet.ensureDemoFloor(playerId, tx as unknown as PrismaClient);
    });

    return {
      accountId,
      playerId,
      sessionEpoch: 1,
      guideStep: 0,
      contentVersion: this.config.version,
    };
  }

  /**
   * 解析会话。epoch 缺失或与库中不符即拒绝：
   *   - 缺失 -> UNAUTHENTICATED
   *   - 不符 -> SESSION_REPLACED（旧端写入失效）
   */
  async resolveSession(sid: string | undefined, epoch: number | undefined): Promise<{ accountId: string; playerId: string }> {
    if (!sid) throw new AppError('UNAUTHENTICATED', '缺少会话');

    const account = await this.prisma.account.findUnique({ where: { id: sid } });
    if (!account || account.deletedAt) throw new AppError('UNAUTHENTICATED', '会话无效');

    if (epoch === undefined) throw new AppError('UNAUTHENTICATED', '缺少会话代际');
    if (epoch !== account.sessionEpoch) {
      throw new AppError('SESSION_REPLACED', `代际不符：请求 ${epoch}，当前 ${account.sessionEpoch}`);
    }

    const player = await this.prisma.player.findUnique({ where: { accountId: account.id } });
    if (!player) throw new AppError('INTERNAL', '账号缺少玩家记录');

    return { accountId: account.id, playerId: player.id };
  }

  /** 主城摘要（T-17）：一次拿全，减少首屏请求数（NFR-001） */
  async getBootstrap(playerId: string): Promise<BootstrapResponse> {
    const [player, wallet, progress] = await Promise.all([
      this.prisma.player.findUnique({ where: { id: playerId } }),
      this.wallet.getBalances(playerId),
      this.prisma.stageProgress.findMany({ where: { playerId } }),
    ]);
    if (!player) throw new AppError('NOT_FOUND', '玩家不存在');

    const cleared = new Set(progress.filter((p) => p.firstClearAt !== null).map((p) => p.stageId));
    const currentStageId = this.currentStageId(cleared);

    return {
      player: { id: player.id, nickname: player.nickname, level: player.level, exp: player.exp },
      wallet,
      stageProgress: { currentStageId, clearedCount: cleared.size },
      entries: {
        arena: process.env.FEATURE_ARENA !== 'false',
        codex: true,
        assistant: process.env.FEATURE_ASSISTANT !== 'false',
        gacha: true,
      },
      contentVersion: this.config.version,
    };
  }

  /** 当前可推进关卡：按章节与序号，第一个「未首通且前置已通」的 */
  private currentStageId(cleared: Set<string>): string {
    const stages = [...this.config.allStages()].sort((a, b) =>
      a.chapterId === b.chapterId ? a.order - b.order : a.chapterId.localeCompare(b.chapterId),
    );
    for (const s of stages) {
      if (cleared.has(s.id)) continue;
      if (s.unlockAfter.every((d) => cleared.has(d))) return s.id;
    }
    return stages[stages.length - 1]?.id ?? '';
  }

  /** 递增代际：接管或登出时调用，旧端随即失效 */
  async bumpEpoch(accountId: string): Promise<number> {
    const updated = await this.prisma.account.update({
      where: { id: accountId },
      data: { sessionEpoch: { increment: 1 } },
    });
    return updated.sessionEpoch;
  }
}
