// 种子数据 —— 可重复执行（docs/04 §5）
// 运行：npx prisma db seed
//
// 只种「系统级」数据：3 个内置演武对手，各自由独立的系统玩家持有。
//
// 为什么不是一个系统玩家挂 3 份快照：
//   uq_defense_season_player (season_id, player_id) 规定一个玩家每赛季只有一份防守快照。
//   内置对手是「不同的人」，所以是不同玩家，不是同一玩家的多份快照。
//
// 玩家自身数据（初始 120 军令等）在 T-10 创建账号时写入，不在种子范围内。

import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

const SEASON_ID = 's1';

/** 内置对手：覆盖三种典型阵容，便于演示克制与羁绊差异 */
const BUILTIN_OPPONENTS = [
  { key: 'A', nickname: '虎卫营', power: 4200n, team: ['xiahoudun', 'xuchu', 'caocao'] },
  { key: 'B', nickname: '白马义从', power: 4800n, team: ['gongsunzan', 'zhaoyun', 'mateng'] },
  { key: 'C', nickname: '江东水军', power: 3900n, team: ['zhouyu', 'ganning', 'lusu'] },
];

/** 固定 26 位 ULID 形态的 id，保证种子可重复执行且可读 */
const id = (kind, key) => `${kind}${key}`.padEnd(26, '0').slice(0, 26);

async function main() {
  for (const o of BUILTIN_OPPONENTS) {
    const accountId = id('01SEEDACC', o.key);
    const playerId = id('01SEEDPLY', o.key);
    const snapshotId = id('01SEEDSNAP', o.key);

    await prisma.account.upsert({
      where: { id: accountId },
      update: {},
      create: { id: accountId, kind: 'guest', sessionEpoch: 1, createdBy: 'seed' },
    });

    await prisma.player.upsert({
      where: { id: playerId },
      update: {},
      create: {
        id: playerId,
        accountId,
        nickname: o.nickname,
        level: 20,
        createdBy: 'seed',
      },
    });

    await prisma.arenaDefenseSnapshot.upsert({
      where: { id: snapshotId },
      update: { power: o.power, isBuiltin: true },
      create: {
        id: snapshotId,
        playerId,
        seasonId: SEASON_ID,
        power: o.power,
        isBuiltin: true,
        formationSnapshot: {
          name: o.nickname,
          slots: o.team,
          leaderHeroId: o.team[0],
          formationIndex: 0,
        },
        createdBy: 'seed',
      },
    });
  }

  const counts = {
    accounts: await prisma.account.count(),
    players: await prisma.player.count(),
    builtinSnapshots: await prisma.arenaDefenseSnapshot.count({ where: { isBuiltin: true } }),
  };
  console.log('[seed] ok', counts);
}

main()
  .catch((e) => {
    console.error('[seed] failed', e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
