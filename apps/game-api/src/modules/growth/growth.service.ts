/**
 * 养成：升级 / 突破 / 觉醒（T-14，FR-010 / AC-020 / AC-021）
 *
 * 两个硬约束：
 *   1. 扣钱与改角色**必须同事务** —— 否则会出现「钱扣了级没升」
 *   2. 预览与确认**必须同版本** —— 否则玩家看到的价格和实际扣的不一样（STALE_VERSION）
 *
 * 数值平衡属 D05，此处系数是占位，集中在本文件顶部便于替换。
 */

import type { PrismaClient } from '@prisma/client';

import type { AssetId, GrowthOp, GrowthResponse } from '@sanguo/contracts';
import type { ConfigStore } from '@sanguo/config-schema';

import { AppError } from '../../common/app-error';
import { ulid } from '../../common/ulid';
import type { WalletService } from '../wallet/wallet.service';

export const GROWTH_LIMITS = {
  maxLevel: 100,
  maxStar: 5,
  maxAwaken: 3,
  /** 突破前置等级：5 阶对应 20/40/60/80/100（PRD 养成线） */
  breakthroughLevels: [20, 40, 60, 80, 100] as const,
} as const;

/** 占位数值，待 D05 经济表定稿后整体替换 */
export const GROWTH_COST = {
  levelUpGoldPerLevel: 120,
  breakthroughBaseGold: 5000,
  awakenGold: 20000,
  awakenSoulPerLevel: 30,
} as const;

export interface GrowthCostLine {
  assetId: AssetId;
  amount: number;
}

export interface PreviewResult extends GrowthResponse {
  op: GrowthOp;
  /** 客户端确认时必须原样带回 */
  previewVersion: number;
  /** 已到上限时的可读原因，供 UI 直接展示 */
  blockedReason?: string;
}

/** FNV-1a 32 位，把「当前养成状态 + 配置版本 + 操作」压成一个整数 */
export function previewVersionOf(
  configVersion: string,
  level: number,
  star: number,
  awaken: number,
  op: GrowthOp,
): number {
  const s = `${configVersion}|${level}|${star}|${awaken}|${op}`;
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h % 2_147_483_647;
}

export class GrowthService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly wallet: WalletService,
    private readonly config: ConfigStore,
  ) {}

  /** 预览：只算不写。ACK: 与确认使用同一份规则与版本（AC-041） */
  async preview(playerId: string, heroInstanceId: string, op: Exclude<GrowthOp, 'preview'>): Promise<PreviewResult> {
    const row = await this.loadOwned(playerId, heroInstanceId);
    return this.build(row, op);
  }

  /** 确认：校验版本 → 限位 → 同事务扣费与写入 */
  async apply(
    playerId: string,
    heroInstanceId: string,
    input: { op: GrowthOp; previewVersion: number },
  ): Promise<GrowthResponse> {
    const op = input.op === 'preview' ? 'level_up' : input.op;
    const row = await this.loadOwned(playerId, heroInstanceId);
    const preview = await this.build(row, op);

    if (preview.previewVersion !== input.previewVersion) {
      throw new AppError('STALE_VERSION', '预览已过期，请重新预览');
    }
    if (preview.blockedReason) {
      throw new AppError('LIMIT_REACHED', preview.blockedReason);
    }

    const txnId = ulid();
    await this.prisma.$transaction(async (tx) => {
      const txClient = tx as unknown as PrismaClient;

      // 1) 扣费（同事务，失败整体回滚 —— AC-021）
      await this.wallet.changeInTx(txClient, {
        playerId,
        txnId,
        reason: 'growth',
        configVersion: this.config.version,
        lines: preview.cost.map((c) => ({ assetId: c.assetId, delta: -c.amount })),
      });

      // 2) 写养成结果
      await tx.playerHero.update({
        where: { id: heroInstanceId },
        data: {
          level: preview.hero.level,
          star: preview.hero.star,
          awaken: preview.hero.awaken,
        },
      });
    });

    // 返回**已应用**的结果，不是下一级的预览
    return {
      hero: preview.hero,
      cost: preview.cost,
      before: preview.before,
      after: preview.after,
    };
  }

  private async loadOwned(playerId: string, heroInstanceId: string) {
    const row = await this.prisma.playerHero.findUnique({ where: { id: heroInstanceId } });
    if (!row || row.deletedAt) throw new AppError('NOT_FOUND', '武将不存在');
    if (row.playerId !== playerId) throw new AppError('FORBIDDEN', '不是你的武将');
    this.config.hero(row.heroTemplateId);
    return row;
  }

  private async build(
    row: { id: string; heroTemplateId: string; level: number; star: number; awaken: number },
    op: Exclude<GrowthOp, 'preview'>,
  ): Promise<PreviewResult> {
    const { maxLevel, maxStar, maxAwaken, breakthroughLevels } = GROWTH_LIMITS;

    let level = row.level;
    let star = row.star;
    let awaken = row.awaken;
    const cost: GrowthCostLine[] = [];
    let blockedReason: string | undefined;

    if (op === 'level_up') {
      if (level >= maxLevel) {
        blockedReason = `等级已达上限 ${maxLevel}`;
      } else {
        level += 1;
        cost.push({ assetId: 'gold', amount: GROWTH_COST.levelUpGoldPerLevel * level });
      }
    } else if (op === 'breakthrough') {
      if (star >= maxStar) {
        blockedReason = `突破已达上限 ${maxStar} 阶`;
      } else {
        const need = breakthroughLevels[star] ?? maxLevel;
        if (level < need) {
          throw new AppError('ILLEGAL_ACTION', `突破 ${star + 1} 阶需等级 ${need}，当前 ${level}`);
        }
        star += 1;
        cost.push({ assetId: 'gold', amount: GROWTH_COST.breakthroughBaseGold * (star + 1) });
      }
    } else {
      if (awaken >= maxAwaken) {
        blockedReason = `觉醒已达上限 ${maxAwaken} 阶`;
      } else {
        awaken += 1;
        cost.push({ assetId: 'gold', amount: GROWTH_COST.awakenGold });
        cost.push({ assetId: 'hero_soul', amount: GROWTH_COST.awakenSoulPerLevel * awaken });
      }
    }

    const before = { level: row.level, star: row.star, awaken: row.awaken };

    return {
      op,
      hero: { level, star, awaken },
      cost,
      before,
      after: { level, star, awaken },
      previewVersion: previewVersionOf(this.config.version, row.level, row.star, row.awaken, op),
      ...(blockedReason ? { blockedReason } : {}),
    };
  }
}
