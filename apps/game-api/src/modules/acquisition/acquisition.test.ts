import { execSync } from 'node:child_process';
import { join } from 'node:path';

import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadContentFromDist } from '../../config/config.loader';
import { ulid } from '../../common/ulid';
import { AccountService } from '../account/account.service';
import { WalletService } from '../wallet/wallet.service';
import { AcquisitionService, SOUL_PER_DUPLICATE } from './acquisition.service';

const TEST_DB = process.env.TEST_DATABASE_URL ?? 'mysql://sanguo:sanguo@localhost:3308/sanguo_test';

let prisma: PrismaClient;
let gacha: AcquisitionService;
let wallet: WalletService;
let account: AccountService;
let store: ReturnType<typeof loadContentFromDist>['store'];
const createdDevices: string[] = [];

beforeAll(async () => {
  execSync('npx prisma migrate deploy', {
    cwd: join(process.cwd(), 'apps', 'game-api'),
    env: { ...process.env, DATABASE_URL: TEST_DB },
    stdio: 'ignore',
  });
  prisma = new PrismaClient({ datasourceUrl: TEST_DB });
  store = loadContentFromDist(join(process.cwd(), 'content', 'dist')).store;
  wallet = new WalletService(prisma);
  account = new AccountService(prisma, wallet, store);
  gacha = new AcquisitionService(prisma, wallet, store);
}, 120_000);

afterAll(async () => {
  const accounts = await prisma.account.findMany({ where: { deviceId: { in: createdDevices } } });
  const ids = accounts.map((a) => a.id);
  const players = await prisma.player.findMany({ where: { accountId: { in: ids } } });
  const pids = players.map((p) => p.id);
  for (const model of ['pityState', 'formation', 'playerHero', 'assetLedger', 'wallet'] as const) {
    await (prisma[model] as any).deleteMany({ where: { playerId: { in: pids } } });
  }
  await prisma.player.deleteMany({ where: { id: { in: pids } } });
  await prisma.account.deleteMany({ where: { id: { in: ids } } });
  await prisma.$disconnect();
});

async function newPlayer(): Promise<string> {
  const d = `dev-${ulid()}`;
  createdDevices.push(d);
  const s = await account.createGuestSession({ deviceId: d, clientVersion: '0.1.0' });
  return s.playerId;
}

async function topUp(playerId: string, assetId: 'recruit_ticket', n: number): Promise<void> {
  await prisma.wallet.updateMany({
    where: { playerId, assetId },
    data: { balance: BigInt(n), version: { increment: 1 } },
  });
}

describe('T-15 · 招募与保底（AC-018 / AC-019）', () => {
  it('概率公示与配置同源，总和为 10000', async () => {
    const p = gacha.getProbabilities('standard');
    const sum = p.rates.reduce((s, r) => s + r.rate, 0);
    expect(sum).toBe(10000);
    expect(p.pityThreshold).toBe(60);
    expect(p.version).toBe(store.version);
  });

  it('单抽消耗 1 张招贤令，结果落在池内武将', async () => {
    const pid = await newPlayer();
    const before = (await wallet.getBalances(pid)).find((b) => b.assetId === 'recruit_ticket')!.balance;

    const r = await gacha.pull(pid, 'standard', 1);
    expect(r.results).toHaveLength(1);
    expect(store.pool('standard').heroIds).toContain(r.results[0]!.heroTemplateId);

    const after = (await wallet.getBalances(pid)).find((b) => b.assetId === 'recruit_ticket')!.balance;
    expect(after).toBe(before - 1);
  });

  it('AC-018 第 60 抽必出 SSR 且计数重置', async () => {
    const pid = await newPlayer();
    await topUp(pid, 'recruit_ticket', 10);

    // 伪造「已连抽 59 次未出 SSR」
    await prisma.pityState.create({
      data: {
        id: ulid(),
        playerId: pid,
        pityGroupId: 'standard',
        periodId: 'season1',
        counter: 59,
        total: 59,
      },
    });

    const r = await gacha.pull(pid, 'standard', 1);
    expect(r.results[0]!.rarity).toBe('SSR');
    expect(r.pity.counter).toBe(0);
    expect(r.pity.reset).toBe(true);

    const saved = await prisma.pityState.findFirst({ where: { playerId: pid, pityGroupId: 'standard' } });
    expect(saved?.counter).toBe(0);
  });

  it('保底未到时不强出 SSR（第 58 抽仍按概率）', async () => {
    const pid = await newPlayer();
    await topUp(pid, 'recruit_ticket', 10);
    await prisma.pityState.create({
      data: { id: ulid(), playerId: pid, pityGroupId: 'standard', periodId: 'season1', counter: 57, total: 57 },
    });
    const r = await gacha.pull(pid, 'standard', 1);
    // 只断言不是「被保底强制」：计数要么归零（真出了 SSR）要么变成 58
    expect([0, 58]).toContain(r.pity.counter);
  });

  it('AC-019 抽到已拥有武将转将魂，不再生成新实例', async () => {
    const pid = await newPlayer();
    await topUp(pid, 'recruit_ticket', 10);

    // 先让玩家拥有池内全部武将
    for (const hid of store.pool('standard').heroIds) {
      await prisma.playerHero.create({
        data: { id: ulid(), playerId: pid, heroTemplateId: hid, level: 1, star: 0, awaken: 0 },
      });
    }
    const ownedBefore = await prisma.playerHero.count({ where: { playerId: pid } });
    const soulBefore = (await wallet.getBalances(pid)).find((b) => b.assetId === 'hero_soul')!.balance;

    const r = await gacha.pull(pid, 'standard', 10);

    expect(r.results.every((x) => x.isNew === false)).toBe(true);
    expect(r.souls[0]).toEqual({ assetId: 'hero_soul', amount: SOUL_PER_DUPLICATE * 10 });
    expect(await prisma.playerHero.count({ where: { playerId: pid } })).toBe(ownedBefore);

    const soulAfter = (await wallet.getBalances(pid)).find((b) => b.assetId === 'hero_soul')!.balance;
    expect(soulAfter).toBe(soulBefore + SOUL_PER_DUPLICATE * 10);
  });

  it('十连最多扣 10 张；新武将按 isNew 创建实例', async () => {
    const pid = await newPlayer();
    const r = await gacha.pull(pid, 'standard', 10);

    const newCount = r.results.filter((x) => x.isNew).length;
    expect(await prisma.playerHero.count({ where: { playerId: pid } })).toBe(newCount);
    const tickets = (await wallet.getBalances(pid)).find((b) => b.assetId === 'recruit_ticket')!.balance;
    expect(tickets).toBe(0);
  });

  it('招贤令不足整体拒绝，不产生将也不产生流水', async () => {
    const pid = await newPlayer();
    await topUp(pid, 'recruit_ticket', 3);

    await expect(gacha.pull(pid, 'standard', 10)).rejects.toMatchObject({ code: 'INSUFFICIENT_ASSET' });
    expect(await prisma.playerHero.count({ where: { playerId: pid } })).toBe(0);
    expect(await prisma.assetLedger.count({ where: { playerId: pid, reason: 'gacha' } })).toBe(0);
  });

  it('非法抽数被拒', async () => {
    const pid = await newPlayer();
    await expect(gacha.pull(pid, 'standard', 5)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('流水可对账：扣费与将魂在同一 txnId 下', async () => {
    const pid = await newPlayer();
    await topUp(pid, 'recruit_ticket', 10);
    for (const hid of store.pool('standard').heroIds) {
      await prisma.playerHero.create({
        data: { id: ulid(), playerId: pid, heroTemplateId: hid, level: 1, star: 0, awaken: 0 },
      });
    }
    await gacha.pull(pid, 'standard', 10);

    const rows = await prisma.assetLedger.findMany({ where: { playerId: pid, reason: 'gacha' } });
    const txns = new Set(rows.map((r) => r.txnId));
    expect(txns.size).toBe(1);
    expect(rows.map((r) => r.assetId).sort()).toEqual(['hero_soul', 'recruit_ticket']);
    expect(Number(rows.find((r) => r.assetId === 'recruit_ticket')!.deltaAmount)).toBe(-10);
    expect(Number(rows.find((r) => r.assetId === 'hero_soul')!.deltaAmount)).toBe(SOUL_PER_DUPLICATE * 10);
  });
});
