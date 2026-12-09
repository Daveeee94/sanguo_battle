import { execSync } from 'node:child_process';
import { join } from 'node:path';

import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadContentFromDist } from '../../config/config.loader';
import { ulid } from '../../common/ulid';
import { AccountService } from '../account/account.service';
import { HeroService } from '../hero/hero.service';
import { StageService } from '../stage/stage.service';
import { WalletService } from '../wallet/wallet.service';
import { ROMANCE_UNLOCK_LEVEL } from './codex.service';
import { CodexService } from './codex.service';

const TEST_DB = process.env.TEST_DATABASE_URL ?? 'mysql://sanguo:sanguo@localhost:3308/sanguo_test';

let prisma: PrismaClient;
let codex: CodexService;
let stages: StageService;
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
  const wallet = new WalletService(prisma);
  account = new AccountService(prisma, wallet, store);
  heroes = new HeroService(prisma, store);
  codex = new CodexService(prisma, store);
  stages = new StageService(prisma, store);
}, 120_000);

afterAll(async () => {
  const accounts = await prisma.account.findMany({ where: { deviceId: { in: createdDevices } } });
  const ids = accounts.map((a) => a.id);
  const players = await prisma.player.findMany({ where: { accountId: { in: ids } } });
  const pids = players.map((p) => p.id);
  for (const model of ['codexUnlock', 'stageProgress', 'pityState', 'formation', 'playerHero', 'assetLedger', 'wallet'] as const) {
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

describe('T-16 · 图鉴与史演双轨（AC-024）', () => {
  it('未拥有武将时两轨皆锁定，且正文为 null', async () => {
    const pid = await newPlayer();
    const d = await codex.detail(pid, 'guanyu');
    expect(d.tracks.historical.unlocked).toBe(false);
    expect(d.tracks.historical.text).toBeNull();
    expect(d.tracks.romance.unlocked).toBe(false);
    expect(d.tracks.romance.text).toBeNull();
    // 出处仍然可见，便于玩家知道"有这东西"
    expect(d.tracks.historical.source).toContain('三国志');
  });

  it('拥有武将后解锁「史」，但「演义」仍锁', async () => {
    const pid = await newPlayer();
    await heroes.grantHero(pid, 'guanyu');
    const d = await codex.detail(pid, 'guanyu');
    expect(d.tracks.historical.unlocked).toBe(true);
    expect(d.tracks.historical.text).toContain('关羽字云长');
    expect(d.tracks.romance.unlocked).toBe(false);
    expect(d.tracks.romance.text).toBeNull();
  });

  it(`武将达 ${ROMANCE_UNLOCK_LEVEL} 级后解锁「演义」，两轨独立互不覆盖`, async () => {
    const pid = await newPlayer();
    const g = await heroes.grantHero(pid, 'guanyu');
    await prisma.playerHero.update({ where: { id: g.heroInstanceId }, data: { level: ROMANCE_UNLOCK_LEVEL } });

    const d = await codex.detail(pid, 'guanyu');
    expect(d.tracks.historical.unlocked).toBe(true);
    expect(d.tracks.romance.unlocked).toBe(true);
    expect(d.tracks.historical.text).toContain('关羽字云长');
    expect(d.tracks.romance.text).toContain('玄德看其人');
    expect(d.tracks.historical.source).toContain('三国志');
    expect(d.tracks.romance.source).toContain('三国演义');
    expect(d.tracks.historical.text).not.toBe(d.tracks.romance.text);
  });

  it('列表给出收集度，解锁越多越高', async () => {
    const pid = await newPlayer();
    const before = await codex.list(pid);
    expect(before.completionRate).toBe(0);

    await heroes.grantHero(pid, 'guanyu');
    const after = await codex.list(pid);
    expect(after.completionRate).toBeGreaterThan(0);
    expect(after.items.find((i) => i.entryId === 'guanyu')?.collected).toBe(true);
  });

  it('读取不存在的图鉴条目返回 NOT_FOUND', async () => {
    await newPlayer(); // 保证处于已登录语境
    await expect(codex.assertEntryExists('nobody')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('T-18 · 地图与解锁（AC-003 / AC-004）', () => {
  it('AC-003 首关默认解锁，后续关卡显示锁定原因', async () => {
    const pid = await newPlayer();
    const map = await stages.listMap(pid);

    expect(map.chapters.length).toBeGreaterThan(0);
    const ch1 = map.chapters.find((c) => c.chapterId === 'ch1')!;
    expect(ch1.nodes[0]?.unlocked).toBe(true);
    expect(ch1.nodes[1]?.unlocked).toBe(false);
    expect(ch1.nodes[1]?.lockReason).toContain('ch1_01');
  });

  it('AC-003 首通前一关后，后一关解锁', async () => {
    const pid = await newPlayer();
    await prisma.stageProgress.create({
      data: { id: ulid(), playerId: pid, stageId: 'ch1_01', stars: 3, firstClearAt: new Date(), clearCount: 1 },
    });

    const map = await stages.listMap(pid);
    const ch1 = map.chapters.find((c) => c.chapterId === 'ch1')!;
    expect(ch1.nodes[0]?.firstClear).toBe(true);
    expect(ch1.nodes[0]?.stars).toBe(3);
    expect(ch1.nodes[1]?.unlocked).toBe(true);
    expect(ch1.nodes[1]?.lockReason).toBeUndefined();
  });

  it('当前关卡随进度推进', async () => {
    const pid = await newPlayer();
    expect(await stages.getCurrentStage(pid)).toBe('ch1_01');

    await prisma.stageProgress.create({
      data: { id: ulid(), playerId: pid, stageId: 'ch1_01', stars: 1, firstClearAt: new Date(), clearCount: 1 },
    });
    expect(await stages.getCurrentStage(pid)).toBe('ch1_02');
  });

  it('未解锁关卡开战被拒（assertUnlocked 负向分支）', async () => {
    const pid = await newPlayer();
    await expect(stages.assertUnlocked(pid, 'ch1_02')).rejects.toMatchObject({ code: 'ILLEGAL_ACTION' });
    await expect(stages.assertUnlocked(pid, 'ch1_01')).resolves.toBeUndefined();
  });

  it('AC-004 解锁环在配置期已被拦截，运行期不再出现（content:verify 覆盖）', async () => {
    // 运行期只验「环不存在时能正常算出地图」；环本身由 tools/content-pipeline 拦截
    const pid = await newPlayer();
    const map = await stages.listMap(pid);
    expect(map.currentStageId).toBe('ch1_01');
  });
});

describe('T-17 · 主城聚合', () => {
  it('bootstrap 的当前关卡取自进度，而非写死第一章首关', async () => {
    const pid = await newPlayer();
    await prisma.stageProgress.create({
      data: { id: ulid(), playerId: pid, stageId: 'ch1_01', stars: 2, firstClearAt: new Date(), clearCount: 1 },
    });
    const b = await account.getBootstrap(pid);
    expect(b.stageProgress.currentStageId).toBe('ch1_02');
    expect(b.stageProgress.clearedCount).toBe(1);
    expect(b.entries.codex).toBe(true);
    expect(b.wallet).toHaveLength(7);
  });
});
