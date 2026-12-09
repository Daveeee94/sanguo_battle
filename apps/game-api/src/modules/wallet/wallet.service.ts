/**
 * 钱包与资产流水（T-11，FR-010 前置）
 *
 * 三条不变量：
 *   1. 余额永不为负 —— 数据库 CHECK 兜底，应用层先判
 *   2. 同 (playerId, txnId, lineNo) 只产生一笔 —— 唯一索引兜底
 *   3. 并发扣款只有一个成功 —— 用 version 做 CAS，不用悲观锁
 */

import type { PrismaClient } from '@prisma/client';

import { ASSET_ID, type AssetId } from '@sanguo/contracts';

import { AppError, insufficientAsset, staleVersion } from '../../common/app-error';

export interface LedgerLine {
  assetId: AssetId;
  /** 正为增，负为减；不允许 0 */
  delta: number;
}

export interface ChangeAssetInput {
  playerId: string;
  txnId: string;
  reason: string;
  lines: LedgerLine[];
  configVersion?: string;
}

/** 新玩家的初始资产（01 F02：军令上限 120；新手给 10 抽与少量铜钱） */
export const INITIAL_ASSETS: ReadonlyArray<{ assetId: AssetId; balance: number }> = [
  { assetId: 'gold', balance: 10000 },
  { assetId: 'yuanbao', balance: 0 },
  { assetId: 'stamina', balance: 120 },
  { assetId: 'recruit_ticket', balance: 10 },
  { assetId: 'subdue_kit', balance: 0 },
  { assetId: 'hero_soul', balance: 0 },
  { assetId: 'merit', balance: 0 },
];

export class WalletService {
  constructor(private readonly prisma: PrismaClient) {}

  /** 建号时一次性建齐 7 个钱包；已存在则跳过（可重复调用） */
  async ensureWallets(playerId: string, tx?: PrismaClient): Promise<void> {
    const db = tx ?? this.prisma;
    for (const a of INITIAL_ASSETS) {
      await db.wallet.upsert({
        where: { playerId_assetId: { playerId, assetId: a.assetId } },
        update: {},
        create: {
          id: newUlid(),
          playerId,
          assetId: a.assetId,
          balance: BigInt(a.balance),
        },
      });
    }
  }

  async getBalances(playerId: string): Promise<{ assetId: AssetId; balance: number }[]> {
    const rows = await this.prisma.wallet.findMany({
      where: { playerId, deletedAt: null },
      orderBy: { assetId: 'asc' },
    });
    return rows.map((r) => ({ assetId: r.assetId as AssetId, balance: Number(r.balance) }));
  }

  /**
   * 原子变动多种资产。任一行为负则整体拒绝（AC-021：不扣部分资源）。
   * 幂等：同 txnId 重放返回当前余额，不产生第二笔流水。
   */
  async change(input: ChangeAssetInput): Promise<{ assetId: AssetId; balance: number }[]> {
    try {
      await this.prisma.$transaction(async (tx) => {
        await this.applyLines(tx as unknown as PrismaClient, input);
      });
    } catch (e) {
      // 并发同键：唯一索引冲突视为已处理，读回当前值（幂等）
      if (isUniqueViolation(e)) return this.getBalances(input.playerId);
      throw e;
    }
    return this.getBalances(input.playerId);
  }

  /**
   * 在**调用方的事务**内变动资产。
   * 养成这类「扣钱 + 改角色」必须同事务，否则会出现钱扣了级没升。
   */
  async changeInTx(tx: PrismaClient, input: ChangeAssetInput): Promise<void> {
    await this.applyLines(tx, input);
  }

  private async applyLines(tx: PrismaClient, input: ChangeAssetInput): Promise<void> {
    const { playerId, txnId, reason, lines, configVersion } = input;
    if (lines.length === 0) throw new AppError('BAD_REQUEST', 'lines 不能为空');
    if (lines.some((l) => l.delta === 0)) throw new AppError('BAD_REQUEST', 'delta 不能为 0');

    // 幂等：先查该 txnId 是否已落过账
    const existed = await tx.assetLedger.count({ where: { playerId, txnId } });
    if (existed > 0) return;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      const wallet = await tx.wallet.findUnique({
        where: { playerId_assetId: { playerId, assetId: line.assetId } },
      });
      if (!wallet) throw insufficientAsset(`未持有资产 ${line.assetId}`);

      const current = Number(wallet.balance);
      const next = current + line.delta;
      if (line.delta < 0 && next < 0) {
        throw insufficientAsset(`${line.assetId} 不足：需要 ${-line.delta}，现有 ${current}`);
      }

      // CAS：版本不匹配说明有人先改了，整笔回滚
      const updated = await tx.wallet.updateMany({
        where: { playerId, assetId: line.assetId, version: wallet.version },
        data: { balance: BigInt(next), version: { increment: 1 } },
      });
      if (updated.count === 0) throw staleVersion(`资产 ${line.assetId} 版本冲突`);

      await tx.assetLedger.create({
        data: {
          id: newUlid(),
          playerId,
          txnId,
          lineNo: i,
          assetId: line.assetId,
          deltaAmount: BigInt(line.delta),
          balanceAfter: BigInt(next),
          reason,
          configVersion: configVersion ?? null,
        },
      });
    }
  }

  /** 便捷：单资产扣款 */
  async debit(
    playerId: string,
    assetId: AssetId,
    amount: number,
    txnId: string,
    reason: string,
  ): Promise<{ assetId: AssetId; balance: number }[]> {
    if (amount <= 0) throw new AppError('BAD_REQUEST', 'amount 必须为正');
    return this.change({ playerId, txnId, reason, lines: [{ assetId, delta: -amount }] });
  }
}

function isUniqueViolation(e: unknown): boolean {
  return typeof e === 'object' && e !== null && (e as { code?: string }).code === 'P2002';
}

/** ULID 生成（与 common/ulid 同实现，此处避免循环依赖而内联引用） */
import { ulid } from '../../common/ulid';
function newUlid(): string {
  return ulid();
}

export const ALL_ASSET_IDS = ASSET_ID;
