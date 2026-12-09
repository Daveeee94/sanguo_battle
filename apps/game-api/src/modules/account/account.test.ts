import { execSync } from 'node:child_process';
import { join } from 'node:path';

import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadContentFromDist } from '../../config/config.loader';
import { AppError } from '../../common/app-error';
import { ulid } from '../../common/ulid';
import { WalletService } from '../wallet/wallet.service';
import { AccountService } from './account.service';

const TEST_DB =
  process.env.TEST_DATABASE_URL ?? 'mysql://sanguo:sanguo@localhost:3308/sanguo_test';

let prisma: PrismaClient;
let wallet: WalletService;
let account: AccountService;

const createdDevices: string[] = [];
function device(): string {
  const d = `dev-${ulid()}`;
  createdDevices.push(d);
  return d;
}

beforeAll(async () => {
  // 测试库独立：docs/07 §1 要求每次跑前重建
  execSync('npx prisma migrate deploy', {
    cwd: join(process.cwd(), 'apps', 'game-api'),
    env: { ...process.env, DATABASE_URL: TEST_DB },
    stdio: 'ignore',
  });

  prisma = new PrismaClient({ datasourceUrl: TEST_DB });
  const { store } = loadContentFromDist(join(process.cwd(), 'content', 'dist'));
  wallet = new WalletService(prisma);
  account = new AccountService(prisma, wallet, store);
}, 120_000);

afterAll(async () => {
  if (createdDevices.length > 0) {
    const accounts = await prisma.account.findMany({ where: { deviceId: { in: createdDevices } } });
    const ids = accounts.map((a) => a.id);
    const players = await prisma.player.findMany({ where: { accountId: { in: ids } } });
    const pids = players.map((p) => p.id);
    await prisma.assetLedger.deleteMany({ where: { playerId: { in: pids } } });
    await prisma.wallet.deleteMany({ where: { playerId: { in: pids } } });
    await prisma.player.deleteMany({ where: { id: { in: pids } } });
    await prisma.account.deleteMany({ where: { id: { in: ids } } });
  }
  await prisma.$disconnect();
});

describe('T-10 · 游客登录与会话（AC-001 / AC-002）', () => {
  it('AC-001 首次登录即产生账号、玩家与 7 个钱包', async () => {
    const d = device();
    const s = await account.createGuestSession({ deviceId: d, clientVersion: '0.1.0' });

    expect(s.accountId).toHaveLength(26);
    expect(s.playerId).toHaveLength(26);
    expect(s.sessionEpoch).toBe(1);
    expect(s.contentVersion).toMatch(/^cfg-/);

    const balances = await wallet.getBalances(s.playerId);
    expect(balances).toHaveLength(7);
    expect(balances.find((b) => b.assetId === 'stamina')?.balance).toBe(120);
  });

  /**
   * ADR-033：演示资源模式。
   *
   * 这条用例的意义不只是「开了会给资源」，更是钉住**开关的判定顺序**：
   * 测试环境默认关闭（否则上面那些付费经济的断言全会被免费资源冲掉），
   * 只有显式 `DEMO_UNLIMITED=1` 才打开。
   */
  it('ADR-033 演示资源模式：显式开启后资源补到下限，且不会把高余额改小', async () => {
    const previous = process.env.DEMO_UNLIMITED;
    process.env.DEMO_UNLIMITED = '1';
    try {
      const s = await account.createGuestSession({ deviceId: device(), clientVersion: '0.1.0' });

      const start = await wallet.getBalances(s.playerId);
      expect(start.find((b) => b.assetId === 'recruit_ticket')?.balance).toBe(999);
      expect(start.find((b) => b.assetId === 'stamina')?.balance).toBe(9_999);

      // 花掉一部分后再登录：补回下限，不是加满也不是清空
      await wallet.change({
        playerId: s.playerId,
        txnId: `demo-floor-${ulid()}`,
        reason: 'gacha',
        lines: [{ assetId: 'recruit_ticket', delta: -900 }],
      });
      const spent = await wallet.getBalances(s.playerId);
      expect(spent.find((b) => b.assetId === 'recruit_ticket')?.balance).toBe(99);

      await wallet.ensureDemoFloor(s.playerId);
      const refilled = await wallet.getBalances(s.playerId);
      expect(refilled.find((b) => b.assetId === 'recruit_ticket')?.balance).toBe(999);
    } finally {
      if (previous === undefined) delete process.env.DEMO_UNLIMITED;
      else process.env.DEMO_UNLIMITED = previous;
    }
  });

  it('同 deviceId 重复登录返回同一账号且不新建（幂等）', async () => {    const d = device();
    const a = await account.createGuestSession({ deviceId: d, clientVersion: '0.1.0' });
    const b = await account.createGuestSession({ deviceId: d, clientVersion: '0.1.0' });
    expect(b.accountId).toBe(a.accountId);
    expect(b.playerId).toBe(a.playerId);
    expect(await prisma.account.count({ where: { deviceId: d } })).toBe(1);
  });

  it('不同 deviceId 得到不同账号', async () => {
    const a = await account.createGuestSession({ deviceId: device(), clientVersion: '0.1.0' });
    const b = await account.createGuestSession({ deviceId: device(), clientVersion: '0.1.0' });
    expect(a.accountId).not.toBe(b.accountId);
  });

  it('deviceId 为空时拒绝', async () => {
    await expect(
      account.createGuestSession({ deviceId: '   ', clientVersion: '0.1.0' }),
    ).rejects.toBeInstanceOf(AppError);
  });

  it('AC-002 会话可解析，代际不符时旧端失效（SESSION_REPLACED）', async () => {
    const s = await account.createGuestSession({ deviceId: device(), clientVersion: '0.1.0' });

    const ok = await account.resolveSession(s.accountId, 1);
    expect(ok.playerId).toBe(s.playerId);

    const bumped = await account.bumpEpoch(s.accountId);
    expect(bumped).toBe(2);

    await expect(account.resolveSession(s.accountId, 1)).rejects.toMatchObject({
      code: 'SESSION_REPLACED',
    });
    const after = await account.resolveSession(s.accountId, 2);
    expect(after.playerId).toBe(s.playerId);
  });

  it('缺会话或缺代际返回 UNAUTHENTICATED', async () => {
    await expect(account.resolveSession(undefined, 1)).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
    const s = await account.createGuestSession({ deviceId: device(), clientVersion: '0.1.0' });
    await expect(account.resolveSession(s.accountId, undefined)).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
  });

  it('主城摘要含钱包、进度与入口开关', async () => {
    const s = await account.createGuestSession({ deviceId: device(), clientVersion: '0.1.0' });
    const b = await account.getBootstrap(s.playerId);
    expect(b.wallet).toHaveLength(7);
    expect(b.stageProgress.currentStageId).toBe('ch1_01');
    expect(b.stageProgress.clearedCount).toBe(0);
    expect(b.contentVersion).toBe(s.contentVersion);
  });
});

describe('T-11 · 钱包与流水', () => {
  it('扣款成功并写入流水，余额不为负', async () => {
    const s = await account.createGuestSession({ deviceId: device(), clientVersion: '0.1.0' });
    const txn = ulid();
    const after = await wallet.debit(s.playerId, 'stamina', 30, txn, 'battle_cost');
    expect(after.find((b) => b.assetId === 'stamina')?.balance).toBe(90);

    const ledger = await prisma.assetLedger.findMany({ where: { playerId: s.playerId, txnId: txn } });
    expect(ledger).toHaveLength(1);
    expect(Number(ledger[0]!.deltaAmount)).toBe(-30);
    expect(Number(ledger[0]!.balanceAfter)).toBe(90);
  });

  it('AC-021 余额不足时整体拒绝，不扣部分资源', async () => {
    const s = await account.createGuestSession({ deviceId: device(), clientVersion: '0.1.0' });
    await expect(
      wallet.change({
        playerId: s.playerId,
        txnId: ulid(),
        reason: 'growth',
        lines: [
          { assetId: 'gold', delta: -5000 },
          { assetId: 'yuanbao', delta: -1 },
        ],
      }),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_ASSET' });

    const balances = await wallet.getBalances(s.playerId);
    expect(balances.find((b) => b.assetId === 'gold')?.balance).toBe(10000);
    expect(await prisma.assetLedger.count({ where: { playerId: s.playerId } })).toBe(0);
  });

  it('同一 txnId 重放不产生第二笔流水（幂等）', async () => {
    const s = await account.createGuestSession({ deviceId: device(), clientVersion: '0.1.0' });
    const txn = ulid();
    const first = await wallet.debit(s.playerId, 'gold', 100, txn, 'growth');
    const second = await wallet.change({
      playerId: s.playerId,
      txnId: txn,
      reason: 'growth',
      lines: [{ assetId: 'gold', delta: -100 }],
    });
    expect(second.find((b) => b.assetId === 'gold')?.balance).toBe(
      first.find((b) => b.assetId === 'gold')?.balance,
    );
    expect(await prisma.assetLedger.count({ where: { playerId: s.playerId, txnId: txn } })).toBe(1);
  });

  it('并发扣同一笔余额，只有一笔成功（版本 CAS）', async () => {
    const s = await account.createGuestSession({ deviceId: device(), clientVersion: '0.1.0' });
    // 初始 10000，10 个并发各扣 10000 —— 只能成功一次
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, () =>
        wallet.debit(s.playerId, 'gold', 10000, ulid(), 'battle_cost'),
      ),
    );
    const okCount = results.filter((r) => r.status === 'fulfilled').length;
    expect(okCount).toBe(1);

    const balances = await wallet.getBalances(s.playerId);
    expect(balances.find((b) => b.assetId === 'gold')?.balance).toBe(0);
  });
});
