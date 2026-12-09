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

/**
 * Demo 演示账号的资源底线（ADR-033）。
 *
 * 为什么需要它：十连招募只出**不同**武将，10 张券实测只能凑到 5 人，
 * 而战斗核心按 PRD 要求 6v6 —— 新号永远点不通「出征」。
 * 演示阶段把资源补到够用，让第一次登录就能打到一场完整的仗。
 *
 * 这不是「无限」而是「补到下限」：玩家花掉的会在下次登录补回，
 * 已有余额高于下限的不动，所以资源流水仍然会计数、仍然可审计。
 */
export const DEMO_ASSET_FLOOR: ReadonlyArray<{ assetId: AssetId; balance: number }> = [
  { assetId: 'gold', balance: 999_999 },
  { assetId: 'yuanbao', balance: 9_999 },
  { assetId: 'stamina', balance: 9_999 },
  { assetId: 'recruit_ticket', balance: 999 },
  { assetId: 'subdue_kit', balance: 99 },
  { assetId: 'hero_soul', balance: 99_999 },
  { assetId: 'merit', balance: 99_999 },
];

/**
 * 是否启用演示资源底线。
 *
 * 判定顺序写死，避免「测试环境被动拿到免费资源」这种最难查的失败：
 *   1. `DEMO_UNLIMITED=1` → 开（显式要求）
 *   2. `DEMO_UNLIMITED=0` → 关
 *   3. 否则：开发环境开、**测试与生产关**
 *
 * 为什么测试必须关：T-10/T-11/T-14/T-15 断言的就是「初始 120 军令、10 张券」
 * 和「资产不足要整体拒绝」。演示资源一旦渗进测试，这些用例会成片变红，
 * 而它们在测的是真实的付费经济，不能为了演示而放宽。
 *
 * ⚠️ 上线前必须设 `NODE_ENV=production`：否则玩家会拿到免费资源。
 * 启动时会打一行 warn 提示当前处于演示资源模式。
 */
export function demoResourcesEnabled(): boolean {
  const explicit = process.env.DEMO_UNLIMITED;
  if (explicit === '1') return true;
  if (explicit === '0') return false;
  const env = process.env.NODE_ENV;
  return env !== 'production' && env !== 'test';
}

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

  /**
   * 把演示账号的资源补到下限（ADR-033）。演示模式关闭时是空操作。
   *
   * 只「补到下限」而不是「给到上限」：玩家已经花掉的会在下次登录补回，
   * 已有余额高于下限的一分不动。这样资源流水照样计数，账面仍然可审计。
   */
  async ensureDemoFloor(playerId: string, tx?: PrismaClient): Promise<void> {
    if (!demoResourcesEnabled()) return;
    const db = tx ?? this.prisma;

    for (const a of DEMO_ASSET_FLOOR) {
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
      // 用 updateMany 而不是写死 set：只在低于下限时才动，避免把玩家的余额改小
      await db.wallet.updateMany({
        where: { playerId, assetId: a.assetId, balance: { lt: BigInt(a.balance) } },
        data: { balance: BigInt(a.balance) },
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
