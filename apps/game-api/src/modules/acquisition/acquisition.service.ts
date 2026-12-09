/**
 * 招募与保底（T-15，FR-008 / AC-018 / AC-019）
 *
 * 三条硬约束：
 *   1. 抽样只在**服务端**发生，客户端只收到结果（HR-04）
 *   2. 第 N 抽保底必出 SSR，且计数重置（AC-018）
 *   3. 抽到已拥有武将转将魂，资产流水可对账（AC-019）
 *
 * 为什么用 crypto 随机而不是种子：
 *   招募结果一旦产生就落库，不需要「可重放」。战斗需要复算，抽卡不需要。
 *   使用系统熵源可以避免「种子泄露 → 预测抽卡」的口子。
 */

import { randomInt } from 'node:crypto';

import type { PrismaClient } from '@prisma/client';

import type { AssetId, GachaAttemptResponse, Rarity } from '@sanguo/contracts';
import type { ConfigStore } from '@sanguo/config-schema';

import { AppError } from '../../common/app-error';
import { ulid } from '../../common/ulid';
import type { WalletService } from '../wallet/wallet.service';

/** 重复武将转将魂的数量（占位，待 D06 定档） */
export const SOUL_PER_DUPLICATE = 30;

export interface GachaResultRow {
  heroTemplateId: string;
  rarity: Rarity;
  isNew: boolean;
  soulGained: number;
}

export class AcquisitionService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly wallet: WalletService,
    private readonly config: ConfigStore,
  ) {}

  /** 概率公示（NFR-010）：与抽样使用同一份配置 */
  getProbabilities(poolId: string): { poolId: string; version: string; rates: { rarity: Rarity; rate: number }[]; pityThreshold: number } {
    const pool = this.config.pool(poolId);
    return {
      poolId: pool.id,
      version: this.config.version,
      rates: pool.rates.map((r) => ({ rarity: r.rarity, rate: r.rate })),
      pityThreshold: pool.pityThreshold,
    };
  }

  async pull(playerId: string, poolId: string, times: number): Promise<GachaAttemptResponse> {
    if (times !== 1 && times !== 10) throw new AppError('BAD_REQUEST', '只能单抽或十连');

    const pool = this.config.pool(poolId);
    const cost = pool.costPerPull * times;

    // 候选池：按稀有度分组
    const byRarity = new Map<Rarity, string[]>();
    for (const hid of pool.heroIds) {
      const t = this.config.hero(hid);
      const list = byRarity.get(t.rarity) ?? [];
      list.push(hid);
      byRarity.set(t.rarity, list);
    }

    // 已拥有的武将模板（用于判定转将魂）
    const owned = await this.prisma.playerHero.findMany({
      where: { playerId, deletedAt: null },
      select: { heroTemplateId: true },
    });
    const ownedSet = new Set(owned.map((o) => o.heroTemplateId));

    const pity = await this.prisma.pityState.findUnique({
      where: {
        playerId_pityGroupId_periodId: {
          playerId,
          pityGroupId: pool.pityGroupId,
          periodId: 'season1',
        },
      },
    });
    let counter = pity?.counter ?? 0;
    let total = pity?.total ?? 0;

    // ---- 先在内存里决定结果（抽样不碰库） ----
    const results: GachaResultRow[] = [];
    for (let i = 0; i < times; i++) {
      const forceByPity = pool.pityThreshold > 0 && counter + 1 >= pool.pityThreshold;
      const rarity = forceByPity ? 'SSR' : this.rollRarity(pool.rates);
      const candidates = byRarity.get(rarity);
      if (!candidates || candidates.length === 0) {
        throw new AppError('INTERNAL', `卡池 ${poolId} 缺少 ${rarity} 档武将`);
      }
      const heroTemplateId = candidates[randomInt(0, candidates.length)]!;

      const isNew = !ownedSet.has(heroTemplateId);
      if (isNew) ownedSet.add(heroTemplateId); // 十连内不重复转魂

      results.push({
        heroTemplateId,
        rarity,
        isNew,
        soulGained: isNew ? 0 : SOUL_PER_DUPLICATE,
      });

      counter = rarity === 'SSR' ? 0 : counter + 1;
      total += 1;
    }

    const soulTotal = results.reduce((s, r) => s + r.soulGained, 0);
    const txnId = ulid();

    // ---- 一次事务：扣费 + 发将 + 记保底 ----
    await this.prisma.$transaction(async (tx) => {
      const txClient = tx as unknown as PrismaClient;

      const lines: { assetId: AssetId; delta: number }[] = [
        { assetId: pool.costAssetId as AssetId, delta: -cost },
      ];
      if (soulTotal > 0) lines.push({ assetId: 'hero_soul', delta: soulTotal });

      await this.wallet.changeInTx(txClient, {
        playerId,
        txnId,
        reason: 'gacha',
        configVersion: this.config.version,
        lines,
      });

      for (const r of results) {
        if (!r.isNew) continue;
        await tx.playerHero.create({
          data: { id: ulid(), playerId, heroTemplateId: r.heroTemplateId, level: 1, star: 0, awaken: 0 },
        });
      }

      await tx.pityState.upsert({
        where: {
          playerId_pityGroupId_periodId: {
            playerId,
            pityGroupId: pool.pityGroupId,
            periodId: 'season1',
          },
        },
        update: { counter, total },
        create: {
          id: ulid(),
          playerId,
          pityGroupId: pool.pityGroupId,
          periodId: 'season1',
          counter,
          total,
        },
      });
    });

    const wallet = await this.wallet.getBalances(playerId);

    return {
      results: results.map((r) => ({ heroTemplateId: r.heroTemplateId, rarity: r.rarity, isNew: r.isNew })),
      pity: { counter, threshold: pool.pityThreshold, reset: results.some((r) => r.rarity === 'SSR') },
      souls: soulTotal > 0 ? [{ assetId: 'hero_soul', amount: soulTotal }] : [],
      wallet,
    };
  }

  /** 按万分比抽样；传入的是**配置里的概率表**，与公示同源 */
  private rollRarity(rates: { rarity: Rarity; rate: number }[]): Rarity {
    const roll = randomInt(1, 10001); // 1..10000
    let acc = 0;
    for (const r of rates) {
      acc += r.rate;
      if (roll <= acc) return r.rarity;
    }
    return rates[rates.length - 1]!.rarity;
  }
}
