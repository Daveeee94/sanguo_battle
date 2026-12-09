import { execSync } from 'node:child_process';
import { join } from 'node:path';

import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadContentFromDist } from '../../config/config.loader';
import { ulid } from '../../common/ulid';
import { AccountService } from '../account/account.service';
import { HeroService } from '../hero/hero.service';
import { WalletService } from '../wallet/wallet.service';
import { GROWTH_COST, GROWTH_LIMITS, GrowthService, previewVersionOf } from './growth.service';

const TEST_DB = process.env.TEST_DATABASE_URL ?? 'mysql://sanguo:sanguo@localhost:3308/sanguo_test';

let prisma: PrismaClient;
let growth: GrowthService;
let heroes: HeroService;
let wallet: WalletService;
let account: AccountService;
const createdDevices: string[] = [];

beforeAll(async () => {
  execSync('npx prisma migrate deploy', {
    cwd: join(process.cwd(), 'apps', 'game-api'),
    env: { ...process.env, DATABASE_URL: TEST_DB },
    stdio: 'ignore',
  });
  prisma = new PrismaClient({ datasourceUrl: TEST_DB });
  const { store } = loadContentFromDist(join(process.cwd(), 'content', 'dist'));
  wallet = new WalletService(prisma);
  account = new AccountService(prisma, wallet, store);
  heroes = new HeroService(prisma, store);
  growth = new GrowthService(prisma, wallet, store);
}, 120_000);

afterAll(async () => {
  const accounts = await prisma.account.findMany({ where: { deviceId: { in: createdDevices } } });
  const ids = accounts.map((a) => a.id);
  const players = await prisma.player.findMany({ where: { accountId: { in: ids } } });
  const pids = players.map((p) => p.id);
  for (const model of ['formation', 'playerHero', 'assetLedger', 'wallet'] as const) {
    await (prisma[model] as any).deleteMany({ where: { playerId: { in: pids } } });
  }
  await prisma.player.deleteMany({ where: { id: { in: pids } } });
  await prisma.account.deleteMany({ where: { id: { in: ids } } });
  await prisma.$disconnect();
});

async function setup(): Promise<{ playerId: string; heroId: string; contentVersion: string }> {
  const d = `dev-${ulid()}`;
  createdDevices.push(d);
  const s = await account.createGuestSession({ deviceId: d, clientVersion: '0.1.0' });
  const g = await heroes.grantHero(s.playerId, 'guanyu');
  return { playerId: s.playerId, heroId: g.heroInstanceId, contentVersion: s.contentVersion };
}

describe('T-14 · 养成（AC-020 / AC-021）', () => {
  it('预览只算不写，且带可回传的 previewVersion', async () => {
    const { playerId, heroId, contentVersion } = await setup();
    const p = await growth.preview(playerId, heroId, 'level_up');

    expect(p.hero.level).toBe(2);
    expect(p.cost[0]).toEqual({ assetId: 'gold', amount: GROWTH_COST.levelUpGoldPerLevel * 2 });
    expect(p.previewVersion).toBe(previewVersionOf(contentVersion, 1, 0, 0, 'level_up'));

    const row = await prisma.playerHero.findUnique({ where: { id: heroId } });
    expect(row?.level).toBe(1);
  });

  it('确认成功后等级提升、金币按预览扣除', async () => {
    const { playerId, heroId } = await setup();
    const p = await growth.preview(playerId, heroId, 'level_up');
    const before = (await wallet.getBalances(playerId)).find((b) => b.assetId === 'gold')!.balance;

    await growth.apply(playerId, heroId, { op: 'level_up', previewVersion: p.previewVersion });

    const row = await prisma.playerHero.findUnique({ where: { id: heroId } });
    const after = (await wallet.getBalances(playerId)).find((b) => b.assetId === 'gold')!.balance;
    expect(row?.level).toBe(2);
    expect(after).toBe(before - GROWTH_COST.levelUpGoldPerLevel * 2);
  });

  it('预览版本过期返回 STALE_VERSION（价格不能与确认不一致）', async () => {
    const { playerId, heroId } = await setup();
    const p1 = await growth.preview(playerId, heroId, 'level_up');
    await growth.apply(playerId, heroId, { op: 'level_up', previewVersion: p1.previewVersion });

    await expect(
      growth.apply(playerId, heroId, { op: 'level_up', previewVersion: p1.previewVersion }),
    ).rejects.toMatchObject({ code: 'STALE_VERSION' });
  });

  it('AC-020 等级达上限返回 LIMIT_REACHED，余额与等级都不变', async () => {
    const { playerId, heroId } = await setup();
    await prisma.playerHero.update({ where: { id: heroId }, data: { level: GROWTH_LIMITS.maxLevel } });

    const p = await growth.preview(playerId, heroId, 'level_up');
    expect(p.blockedReason).toContain('上限');

    const before = (await wallet.getBalances(playerId)).find((b) => b.assetId === 'gold')!.balance;
    await expect(
      growth.apply(playerId, heroId, { op: 'level_up', previewVersion: p.previewVersion }),
    ).rejects.toMatchObject({ code: 'LIMIT_REACHED' });

    const row = await prisma.playerHero.findUnique({ where: { id: heroId } });
    expect(row?.level).toBe(GROWTH_LIMITS.maxLevel);
    const after = (await wallet.getBalances(playerId)).find((b) => b.assetId === 'gold')!.balance;
    expect(after).toBe(before);
  });

  it('AC-021 金币不足整体拒绝，等级与余额都不变', async () => {
    const { playerId, heroId } = await setup();
    await prisma.wallet.updateMany({ where: { playerId, assetId: 'gold' }, data: { balance: 0n, version: { increment: 1 } } });

    const p = await growth.preview(playerId, heroId, 'level_up');
    await expect(
      growth.apply(playerId, heroId, { op: 'level_up', previewVersion: p.previewVersion }),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_ASSET' });

    const row = await prisma.playerHero.findUnique({ where: { id: heroId } });
    expect(row?.level).toBe(1);
    const after = (await wallet.getBalances(playerId)).find((b) => b.assetId === 'gold')!.balance;
    expect(after).toBe(0);
    // 失败时不应留下流水
    expect(await prisma.assetLedger.count({ where: { playerId, reason: 'growth' } })).toBe(0);
  });

  it('突破需等级前置，未达等级返回 ILLEGAL_ACTION', async () => {
    const { playerId, heroId } = await setup();
    await expect(growth.preview(playerId, heroId, 'breakthrough')).rejects.toMatchObject({
      code: 'ILLEGAL_ACTION',
    });

    await prisma.playerHero.update({ where: { id: heroId }, data: { level: 20 } });
    const p = await growth.preview(playerId, heroId, 'breakthrough');
    expect(p.hero.star).toBe(1);
  });

  it('突破 5 阶后拒绝继续突破', async () => {
    const { playerId, heroId } = await setup();
    await prisma.playerHero.update({ where: { id: heroId }, data: { level: 100, star: 5 } });
    const p = await growth.preview(playerId, heroId, 'breakthrough');
    expect(p.blockedReason).toContain('上限');
    await expect(
      growth.apply(playerId, heroId, { op: 'breakthrough', previewVersion: p.previewVersion }),
    ).rejects.toMatchObject({ code: 'LIMIT_REACHED' });
  });

  it('觉醒同时消耗金币与将魂；将魂不足则整体拒绝', async () => {
    const { playerId, heroId } = await setup();

    // 将魂为 0，应整体拒绝（金币够也没用）
    const p1 = await growth.preview(playerId, heroId, 'awaken');
    expect(p1.cost.map((c) => c.assetId).sort()).toEqual(['gold', 'hero_soul']);
    await expect(
      growth.apply(playerId, heroId, { op: 'awaken', previewVersion: p1.previewVersion }),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_ASSET' });
    expect((await prisma.playerHero.findUnique({ where: { id: heroId } }))?.awaken).toBe(0);

    // 补足将魂与金币后成功（觉醒要 20000 金币 + 30 将魂，初始号不够）
    await prisma.wallet.updateMany({
      where: { playerId, assetId: 'hero_soul' },
      data: { balance: 100n, version: { increment: 1 } },
    });
    await prisma.wallet.updateMany({
      where: { playerId, assetId: 'gold' },
      data: { balance: 50000n, version: { increment: 1 } },
    });
    const p2 = await growth.preview(playerId, heroId, 'awaken');
    const res = await growth.apply(playerId, heroId, { op: 'awaken', previewVersion: p2.previewVersion });
    expect(res.hero.awaken).toBe(1);

    const soul = (await wallet.getBalances(playerId)).find((b) => b.assetId === 'hero_soul')!.balance;
    expect(soul).toBe(100 - GROWTH_COST.awakenSoulPerLevel);
  });

  it('越权养成他人的武将返回 FORBIDDEN', async () => {
    const a = await setup();
    const b = await setup();
    await expect(growth.preview(b.playerId, a.heroId, 'level_up')).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });
});
