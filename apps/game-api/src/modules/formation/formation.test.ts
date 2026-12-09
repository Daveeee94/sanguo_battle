import { execSync } from 'node:child_process';
import { join } from 'node:path';

import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadContentFromDist } from '../../config/config.loader';
import { ulid } from '../../common/ulid';
import { AccountService } from '../account/account.service';
import { HeroService } from '../hero/hero.service';
import { WalletService } from '../wallet/wallet.service';
import { FormationService, factionBonusOf, SLOT_COUNT } from './formation.service';

const TEST_DB = process.env.TEST_DATABASE_URL ?? 'mysql://sanguo:sanguo@localhost:3308/sanguo_test';

let prisma: PrismaClient;
let formations: FormationService;
let heroes: HeroService;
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
  account = new AccountService(prisma, new WalletService(prisma), store);
  heroes = new HeroService(prisma, store);
  formations = new FormationService(prisma, store);
}, 120_000);

afterAll(async () => {
  const accounts = await prisma.account.findMany({ where: { deviceId: { in: createdDevices } } });
  const ids = accounts.map((a) => a.id);
  const players = await prisma.player.findMany({ where: { accountId: { in: ids } } });
  const pids = players.map((p) => p.id);
  await prisma.formation.deleteMany({ where: { playerId: { in: pids } } });
  await prisma.playerHero.deleteMany({ where: { playerId: { in: pids } } });
  await prisma.assetLedger.deleteMany({ where: { playerId: { in: pids } } });
  await prisma.wallet.deleteMany({ where: { playerId: { in: pids } } });
  await prisma.player.deleteMany({ where: { id: { in: pids } } });
  await prisma.account.deleteMany({ where: { id: { in: ids } } });
  await prisma.$disconnect();
});

/** 建一个玩家并发放指定模板，返回实例 id 列表 */
async function playerWith(templates: string[]): Promise<{ playerId: string; ids: string[] }> {
  const d = `dev-${ulid()}`;
  createdDevices.push(d);
  const s = await account.createGuestSession({ deviceId: d, clientVersion: '0.1.0' });
  const ids: string[] = [];
  for (const t of templates) {
    const g = await heroes.grantHero(s.playerId, t);
    ids.push(g.heroInstanceId);
  }
  return { playerId: s.playerId, ids };
}

describe('T-13 · 编队与羁绊（AC-016 / AC-017）', () => {
  it('阵营加成只有两档：3 人 +8%，5 人 +15% 且行动条 +5%', () => {
    expect(factionBonusOf(0)).toEqual({ threshold: 0, troopPct: 0, actionBarPct: 0 });
    expect(factionBonusOf(2)).toEqual({ threshold: 0, troopPct: 0, actionBarPct: 0 });
    expect(factionBonusOf(3)).toEqual({ threshold: 3, troopPct: 8, actionBarPct: 0 });
    expect(factionBonusOf(4)).toEqual({ threshold: 3, troopPct: 8, actionBarPct: 0 });
    expect(factionBonusOf(5)).toEqual({ threshold: 5, troopPct: 15, actionBarPct: 5 });
    expect(factionBonusOf(6)).toEqual({ threshold: 5, troopPct: 15, actionBarPct: 5 });
  });

  it('AC-016 三人同阵营激活 +8%', async () => {
    const { playerId, ids } = await playerWith(['guanyu', 'zhaoyun', 'zhangfei']);
    const r = await formations.save(playerId, 0, {
      slots: [...ids, null, null, null],
      leaderHeroId: ids[0]!,
      version: 0,
    });
    expect(r.factionCount.shu).toBe(3);
    expect(r.factionBonus).toEqual({ threshold: 3, troopPct: 8, actionBarPct: 0 });
  });

  it('AC-016 五人同阵营切换为 +15%/+5%，不是叠加成 23%', async () => {
    const { playerId, ids } = await playerWith(['guanyu', 'zhaoyun', 'zhangfei', 'machao', 'huangzhong']);
    const r = await formations.save(playerId, 0, {
      slots: [...ids, null],
      leaderHeroId: ids[0]!,
      version: 0,
    });
    expect(r.factionCount.shu).toBe(5);
    expect(r.factionBonus.troopPct).toBe(15);
    expect(r.factionBonus.troopPct).not.toBe(23);
    expect(r.factionBonus.actionBarPct).toBe(5);
    expect(r.factionBonus.threshold).toBe(5);
  });

  it('羁绊名单全员在场才激活（五虎上将）', async () => {
    const three = await playerWith(['guanyu', 'zhaoyun', 'zhangfei']);
    const r3 = await formations.save(three.playerId, 0, {
      slots: [...three.ids, null, null, null],
      leaderHeroId: three.ids[0]!,
      version: 0,
    });
    const wuhu3 = r3.bonds.find((b) => b.bondId === 'wuhu');
    expect(wuhu3?.active).toBe(false);

    const five = await playerWith(['guanyu', 'zhaoyun', 'zhangfei', 'machao', 'huangzhong']);
    const r5 = await formations.save(five.playerId, 0, {
      slots: [...five.ids, null],
      leaderHeroId: five.ids[0]!,
      version: 0,
    });
    expect(r5.bonds.find((b) => b.bondId === 'wuhu')?.active).toBe(true);
  });

  it('主将不在槽位内被拒', async () => {
    const { playerId, ids } = await playerWith(['guanyu']);
    await expect(
      formations.save(playerId, 0, { slots: [...ids, null, null, null, null, null], leaderHeroId: 'someone-else', version: 0 }),
    ).rejects.toMatchObject({ code: 'ILLEGAL_ACTION' });
  });

  it('放入他人武将或不存在武将都被拒', async () => {
    const a = await playerWith(['guanyu']);
    const b = await playerWith(['zhaoyun']);

    await expect(
      formations.save(a.playerId, 0, { slots: [b.ids[0]!, null, null, null, null, null], leaderHeroId: b.ids[0]!, version: 0 }),
    ).rejects.toMatchObject({ code: 'ILLEGAL_ACTION' });

    await expect(
      formations.save(a.playerId, 0, { slots: ['ghost-instance', null, null, null, null, null], leaderHeroId: 'ghost-instance', version: 0 }),
    ).rejects.toMatchObject({ code: 'ILLEGAL_ACTION' });
  });

  it('同一武将重复上阵被拒', async () => {
    const { playerId, ids } = await playerWith(['guanyu']);
    await expect(
      formations.save(playerId, 0, { slots: [ids[0]!, ids[0]!, null, null, null, null], leaderHeroId: ids[0]!, version: 0 }),
    ).rejects.toMatchObject({ code: 'ILLEGAL_ACTION' });
  });

  it('槽位不是 6 个被拒', async () => {
    const { playerId } = await playerWith([]);
    await expect(
      formations.save(playerId, 0, { slots: [null], leaderHeroId: null, version: 0 }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('版本不符返回 STALE_VERSION，保存成功后版本自增', async () => {
    const { playerId, ids } = await playerWith(['guanyu', 'zhaoyun']);
    const first = await formations.save(playerId, 0, {
      slots: [ids[0]!, ids[1]!, null, null, null, null],
      leaderHeroId: ids[0]!,
      version: 0,
    });
    expect(first.version).toBe(1);

    await expect(
      formations.save(playerId, 0, { slots: [ids[0]!, null, null, null, null, null], leaderHeroId: ids[0]!, version: 0 }),
    ).rejects.toMatchObject({ code: 'STALE_VERSION' });

    const second = await formations.save(playerId, 0, {
      slots: [ids[0]!, null, null, null, null, null],
      leaderHeroId: ids[0]!,
      version: 1,
    });
    expect(second.version).toBe(2);
  });

  it('从未保存过时读取返回空编队，且不产生数据库行', async () => {
    const { playerId } = await playerWith([]);
    const f = await formations.getFormation(playerId, 0);
    expect(f.slots).toHaveLength(SLOT_COUNT);
    expect(f.slots.every((s) => s === null)).toBe(true);
    expect(f.version).toBe(0);
    expect(await prisma.formation.count({ where: { playerId } })).toBe(0);
  });

  it('AC-017 空编队不得开战；满编才可', async () => {
    const { playerId, ids } = await playerWith(['guanyu', 'zhaoyun', 'zhangfei', 'machao', 'huangzhong', 'huatuo']);
    await expect(formations.assertBattleReady(playerId, 0)).rejects.toMatchObject({ code: 'ILLEGAL_ACTION' });

    await formations.save(playerId, 0, { slots: ids, leaderHeroId: ids[0]!, version: 0 });
    const ready = await formations.assertBattleReady(playerId, 0);
    expect(ready.slots).toHaveLength(6);
  });
});
