import { PrismaClient } from '@prisma/client';

import { initBattle, stateHash, step } from '@sanguo/battle-core';
import type { BattleCommand, BattleEvent, BattleInit } from '@sanguo/battle-core';

const prisma = new PrismaClient();

interface StoredResponse {
  events?: BattleEvent[];
  stateHash?: string;
}

async function main(): Promise<void> {
  const session = await prisma.battleSession.findFirst({ orderBy: { createdAt: 'desc' } });
  if (!session) {
    console.log('没有战斗');
    return;
  }
  const init = session.initSnapshot as unknown as BattleInit;
  console.log('session.seed        =', String(session.seed).slice(0, 16));
  console.log('initSnapshot.seed   =', String(init.seed).slice(0, 16));
  console.log('seed 一致           =', session.seed === init.seed);
  console.log('init.rules          =', JSON.stringify(init.rules));
  console.log('init.statuses keys  =', Object.keys(init.statuses ?? {}).length);
  console.log('ally[0].skills keys =', Object.keys(init.ally[0]?.skills ?? {}).slice(0, 6));

  const rows = await prisma.battleCommand.findMany({ where: { battleId: session.id }, orderBy: { seq: 'asc' } });
  if (rows.length === 0) {
    console.log('没有指令');
    return;
  }

  const state0 = initBattle(init);
  console.log('fresh init hash     =', stateHash(state0), ' rngCursor=', (state0 as unknown as { rngCursor: number }).rngCursor);

  const first = rows[0]!;
  const cmd = first.payload as unknown as BattleCommand;
  const stored = first.resultEvents as unknown as StoredResponse;

  const res = step(state0, { ...cmd, expectedVersion: state0.version });
  if (!res.ok) {
    console.log('首条指令被拒:', res.reason);
    return;
  }
  const fmt = (list: { phase: string; value?: number; targetSlot?: number }[]): string =>
    JSON.stringify(list.filter((e) => e.phase === 'damage').map((e) => [e.value, e.targetSlot]));

  console.log('stored damage       =', fmt(stored.events ?? []));
  console.log('replay damage       =', fmt(res.events));
  console.log('stored hash         =', stored.stateHash);
  console.log('replay hash         =', stateHash(res.state));
}

void main().finally(() => prisma.$disconnect());
