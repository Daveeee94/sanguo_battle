/**
 * T-27 测试：回放重演（AC-011）
 *
 * 要证明的只有一句话：**用相同种子 + 相同指令序列重演，逐回合状态哈希一致**。
 * 所以测试里不接受「看起来一样」，一律比哈希；篡改一个字段就要能报出分叉点。
 */

import { describe, expect, it } from 'vitest';

import { autoCommand } from '../ai';
import { initBattle } from '../init';
import { step } from '../turn';
import { canonicalState, replay, stateHash, verifyReplay } from './index';
import type { Arm, BattleInit, BattleState, CombatantInit, SkillDef } from '../types';

const ARMS: Arm[] = ['spear', 'cavalry', 'bow', 'strategy', 'siege', 'exotic'];
const MATRIX = Object.fromEntries(ARMS.map((a) => [a, Object.fromEntries(ARMS.map((b) => [b, 1.0]))])) as Record<
  Arm,
  Record<Arm, number>
>;
MATRIX.spear.cavalry = 1.5;
MATRIX.cavalry.bow = 1.5;

const SKILLS: Record<string, SkillDef> = {
  atk_basic: { id: 'atk_basic', name: '普攻', kind: 'physical', target: 'active', moraleCost: 0, maxUses: 0, power: 10000 },
  guanyu_a: { id: 'guanyu_a', name: '青龙偃月', kind: 'physical', target: 'active', moraleCost: 1, maxUses: 0, power: 18000, cooldown: 3 },
  huatuo_a: { id: 'huatuo_a', name: '青囊', kind: 'heal', target: 'all_ally', moraleCost: 1, maxUses: 0, power: 2500, cooldown: 3 },
  aoe: { id: 'aoe', name: '燕人咆哮', kind: 'physical', target: 'all_enemy', moraleCost: 2, maxUses: 0, power: 9000, cooldown: 3 },
};

type Row = [string, Arm, number, number, number, number, number, string[]];
const HEROES: Record<string, Row> = {
  guanyu: ['关羽', 'spear', 96, 92, 75, 78, 9800, ['atk_basic', 'guanyu_a', 'guanyu_a']],
  huatuo: ['华佗', 'exotic', 42, 70, 88, 80, 6000, ['atk_basic', 'huatuo_a', 'huatuo_a']],
  zhangfei: ['张飞', 'spear', 91, 95, 62, 74, 10100, ['atk_basic', 'aoe', 'aoe']],
  liaohua: ['廖化', 'spear', 72, 68, 55, 66, 7200, ['atk_basic', 'guanyu_a', 'guanyu_a']],
  zhoucang: ['周仓', 'siege', 70, 74, 48, 60, 7600, ['atk_basic', 'guanyu_a', 'guanyu_a']],
};

function mk(id: keyof typeof HEROES, side: 'ally' | 'enemy', slot: number): CombatantInit {
  const h = HEROES[id]!;
  return {
    instanceId: `${id}-${side}-${slot}`,
    templateId: id,
    name: h[0],
    arm: h[1],
    faction: 'shu',
    level: 40,
    stats: { force: h[2], command: h[3], intellect: h[4], speed: h[5], troops: h[6] },
    skillIds: [h[7][0]!, h[7][1]!, h[7][2]!],
    skills: SKILLS,
    factionTroopBp: 0,
    factionActionBarBp: 0,
  };
}

function makeInit(seed = 'replay-seed'): BattleInit {
  return {
    battleId: 'b-replay',
    rulesVersion: 'rules-1',
    coreBuild: 'test',
    seed,
    mode: 'story',
    ally: [mk('guanyu', 'ally', 0), mk('huatuo', 'ally', 1), mk('zhangfei', 'ally', 2)],
    enemy: [mk('liaohua', 'enemy', 0), mk('zhoucang', 'enemy', 1), mk('zhangfei', 'enemy', 2)],
    counterMatrix: MATRIX,
    rules: { slotCount: 3 },
  };
}

/**
 * 跑一场并**在过程中**录下逐回合哈希。
 * 关键在于哈希是打的过程中记的，不是 replay 一遍再回填——后者只能证明自己等于自己。
 */
function record(seed = 'replay-seed') {
  let state = initBattle(makeInit(seed));
  const roundHashes: Record<number, string> = { [state.round]: stateHash(state) };
  const commands = [];
  let steps = 0;

  while (state.status === 'active' && steps < 2000) {
    const cmd = autoCommand(state, `auto-${steps}`);
    if (!cmd) break;
    const res = step(state, cmd);
    if (!res.ok) throw new Error(`录制中指令被拒：${res.reason}`);
    commands.push(cmd);
    state = res.state;
    steps += 1;
    roundHashes[state.round] = stateHash(state);
  }

  return {
    record: { init: makeInit(seed), commands, roundHashes },
    liveState: state,
    steps,
  };
}

describe('T-27 · replay（AC-011 逐回合哈希一致）', () => {
  it('回放结果与真实对局逐位一致', () => {
    const { record: rec, liveState } = record();
    expect(verifyReplay(rec).ok).toBe(true);

    const out = replay(rec);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.result.finalHash).toBe(stateHash(liveState));
    expect(out.result.state.round).toBe(liveState.round);
    expect(out.result.state.winner).toBe(liveState.winner);
  });

  it('同种子同指令跑两遍，逐回合哈希全部相同', () => {
    const a = record();
    const b = record();
    expect(a.record.roundHashes).toEqual(b.record.roundHashes);
    expect(stateHash(a.liveState)).toBe(stateHash(b.liveState));
  });

  it('换种子就会分叉（哈希不是常量）', () => {
    const a = record('seed-a');
    const b = record('seed-b');
    expect(stateHash(a.liveState)).not.toBe(stateHash(b.liveState));
  });

  it('每回合都有哈希，且回合数覆盖到最后', () => {
    const { record: rec, liveState } = record();
    const rounds = Object.keys(rec.roundHashes).map(Number).sort((x, y) => x - y);
    expect(rounds.length).toBe(liveState.round);
    expect(rounds[0]).toBe(1);
    expect(rounds[rounds.length - 1]).toBe(liveState.round);
  });

  it('篡改一条指令 → 报 command_rejected，而不是静默算下去', () => {
    const { record: rec } = record();
    const tampered = structuredClone(rec);
    tampered.commands[5] = { ...tampered.commands[5]!, actorSlot: 9 };

    const check = verifyReplay(tampered);
    expect(check.ok).toBe(false);
    if (check.ok) return;
    expect(check.reason).toBe('command_rejected');
  });

  it('篡改录制的哈希 → 指出是第几回合分的叉', () => {
    const { record: rec } = record();
    const tampered = structuredClone(rec);
    tampered.roundHashes[2] = 'deadbeef';

    const check = verifyReplay(tampered);
    if (check.ok || check.reason === 'command_rejected') throw new Error('预期报 round_hash_mismatch');
    expect(check.reason).toBe('round_hash_mismatch');
    expect(check.round).toBe(2);
    expect(check.expected).toBe('deadbeef');
  });
});

describe('T-27 · stateHash（哈希口径）', () => {
  it('与单位的数组顺序无关（不能依赖插入顺序）', () => {
    const state = initBattle(makeInit());
    const shuffled: BattleState = { ...state, units: [...state.units].reverse() };
    expect(stateHash(shuffled)).toBe(stateHash(state));
  });

  it('与状态数组顺序无关，但与数值有关', () => {
    const state = initBattle(makeInit());
    const a: BattleState = structuredClone(state);
    const b: BattleState = structuredClone(state);

    a.units[0]!.statuses = [
      { id: 'burn', remainingRounds: 2, stacks: 1, dotPerRound: 100 },
      { id: 'stun', remainingRounds: 1, stacks: 1 },
    ];
    b.units[0]!.statuses = [
      { id: 'stun', remainingRounds: 1, stacks: 1 },
      { id: 'burn', remainingRounds: 2, stacks: 1, dotPerRound: 100 },
    ];
    expect(stateHash(a)).toBe(stateHash(b));

    b.units[0]!.statuses[0]!.remainingRounds = 2;
    expect(stateHash(a)).not.toBe(stateHash(b));
  });

  it('兵力差 1 点哈希就变（HR-03：不许有「约等于」）', () => {
    const state = initBattle(makeInit());
    const a = structuredClone(state);
    const b = structuredClone(state);
    b.units[0]!.troops -= 1;
    expect(stateHash(a)).not.toBe(stateHash(b));
  });

  it('规范化串里没有 undefined / 浮点噪声', () => {
    const text = canonicalState(initBattle(makeInit()));
    expect(text).not.toContain('undefined');
    expect(text).not.toContain('NaN');
  });
});
