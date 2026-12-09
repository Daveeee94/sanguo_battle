import { execSync } from 'node:child_process';
import { join } from 'node:path';

import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadContentFromDist } from '../../config/config.loader';
import { ulid } from '../../common/ulid';
import { AccountService } from '../account/account.service';
import { WalletService } from '../wallet/wallet.service';
import { computeEffectiveStats, computePower, HeroService, APTITUDE_RATE } from './hero.service';

const TEST_DB = process.env.TEST_DATABASE_URL ?? 'mysql://sanguo:sanguo@localhost:3308/sanguo_test';

let prisma: PrismaClient;
let heroes: HeroService;
let account: AccountService;
const createdDevices: string[] = [];

function device(): string {
  const d = `dev-${ulid()}`;
  createdDevices.push(d);
  return d;
}

beforeAll(async () => {
  execSync('npx prisma migrate deploy', {
    cwd: join(process.cwd(), 'apps', 'game-api'),
    env: { ...process.env, DATABASE_URL: TEST_DB },
    stdio: 'ignore',
  });
  prisma = new PrismaClient({ datasourceUrl: TEST_DB });
  const { store } = loadContentFromDist(join(process.cwd(), 'content', 'dist'));
  account = new AccountService(prisma, new WalletService(prisma), store);
  heroes = new HeroService(prisma, store);
}, 120_000);

afterAll(async () => {
  const accounts = await prisma.account.findMany({ where: { deviceId: { in: createdDevices } } });
  const ids = accounts.map((a) => a.id);
  const players = await prisma.player.findMany({ where: { accountId: { in: ids } } });
  const pids = players.map((p) => p.id);
  await prisma.playerHero.deleteMany({ where: { playerId: { in: pids } } });
  await prisma.assetLedger.deleteMany({ where: { playerId: { in: pids } } });
  await prisma.wallet.deleteMany({ where: { playerId: { in: pids } } });
  await prisma.player.deleteMany({ where: { id: { in: pids } } });
  await prisma.account.deleteMany({ where: { id: { in: ids } } });
  await prisma.$disconnect();
});

async function newPlayer(): Promise<string> {
  const s = await account.createGuestSession({ deviceId: device(), clientVersion: '0.1.0' });
  return s.playerId;
}

describe('T-12 · 武将模板与实例（AC-014 / AC-015）', () => {
  it('发放武将后可在列表看到，且带模板属性', async () => {
    const pid = await newPlayer();
    const g = await heroes.grantHero(pid, 'guanyu');
    expect(g.isNew).toBe(true);

    const list = await heroes.listHeroes(pid);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ heroTemplateId: 'guanyu', name: '关羽', rarity: 'SSR', level: 1 });
  });

  it('AC-014 两名玩家持有同一模板，改一个不影响另一个', async () => {
    const p1 = await newPlayer();
    const p2 = await newPlayer();
    const a = await heroes.grantHero(p1, 'zhaoyun');
    const b = await heroes.grantHero(p2, 'zhaoyun');

    await heroes.setLevel(p1, a.heroInstanceId, 42);

    const h1 = await heroes.getHero(p1, a.heroInstanceId);
    const h2 = await heroes.getHero(p2, b.heroInstanceId);
    expect(h1.level).toBe(42);
    expect(h2.level).toBe(1);
    expect(h2.power).toBeLessThan(h1.power);
    // 模板本身不含可变状态，不需要额外断言「模板未被改」
    expect(h1.heroTemplateId).toBe(h2.heroTemplateId);
  });

  it('AC-015 详情返回六兵种适性与对应发挥比例', async () => {
    const pid = await newPlayer();
    const g = await heroes.grantHero(pid, 'guanyu');
    const h = await heroes.getHero(pid, g.heroInstanceId);

    expect(Object.keys(h.armsAptitude).sort()).toEqual(
      ['bow', 'cavalry', 'exotic', 'siege', 'spear', 'strategy'].sort(),
    );
    expect(h.armsAptitude.spear).toBe('S');
    expect(APTITUDE_RATE.S).toBe(10000);
    expect(APTITUDE_RATE.C).toBe(7500);
  });

  it('非本人持有返回 FORBIDDEN，不存在返回 NOT_FOUND', async () => {
    const p1 = await newPlayer();
    const p2 = await newPlayer();
    const a = await heroes.grantHero(p1, 'guanyu');

    await expect(heroes.getHero(p2, a.heroInstanceId)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(heroes.getHero(p1, 'not-exist')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('重复发放同一模板返回 isNew=false 但生成独立实例', async () => {
    const pid = await newPlayer();
    const first = await heroes.grantHero(pid, 'zhangfei');
    const second = await heroes.grantHero(pid, 'zhangfei');
    expect(first.isNew).toBe(true);
    expect(second.isNew).toBe(false);
    expect(second.heroInstanceId).not.toBe(first.heroInstanceId);
    expect(await heroes.listHeroes(pid)).toHaveLength(2);
  });

  it('等级越界被拒', async () => {
    const pid = await newPlayer();
    const g = await heroes.grantHero(pid, 'guanyu');
    await expect(heroes.setLevel(pid, g.heroInstanceId, 0)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(heroes.setLevel(pid, g.heroInstanceId, 101)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('有效属性按整数计算：突破与觉醒是乘算加成，末尾取整一次', async () => {
    const pid = await newPlayer();
    const g = await heroes.grantHero(pid, 'guanyu');
    const base = await heroes.getHero(pid, g.heroInstanceId);

    await prisma.playerHero.update({ where: { id: g.heroInstanceId }, data: { star: 5, awaken: 3 } });
    const boosted = await heroes.getHero(pid, g.heroInstanceId);

    // 5 阶突破 +40%，3 阶觉醒 +15%，合计 1.55 倍
    expect(boosted.effective.force).toBe(Math.floor((base.effective.force * 15500) / 10000));
    expect(Number.isInteger(boosted.power)).toBe(true);
    expect(boosted.power).toBeGreaterThan(base.power);
  });

  it('战力为整数且随等级单调上升', async () => {
    const pid = await newPlayer();
    const g = await heroes.grantHero(pid, 'guanyu');
    let prev = 0;
    for (const lv of [1, 10, 30, 60]) {
      await heroes.setLevel(pid, g.heroInstanceId, lv);
      const h = await heroes.getHero(pid, g.heroInstanceId);
      expect(h.power).toBeGreaterThan(prev);
      prev = h.power;
    }
  });

  it('适性低的兵种有效属性更低', async () => {
    const { store } = loadContentFromDist(join(process.cwd(), 'content', 'dist'));
    const t = store.hero('guanyu');
    const spear = computeEffectiveStats(t, 50, 0, 0, 'spear'); // S
    const siege = computeEffectiveStats(t, 50, 0, 0, 'siege'); // C
    expect(spear.force).toBeGreaterThan(siege.force);
    expect(computePower(siege)).toBeGreaterThan(0);
  });
});
