/**
 * 回放重演（T-27）
 *
 * AC-011：用相同种子与相同指令序列重演，**逐回合状态哈希一致**，
 * 最终结果与结算记录完全一致。
 *
 * 这件事为什么值得单独做一层：
 *   1. 「我明明赢了却判负」这类争议，只有复算能仲裁——嘴说不清，哈希说得清。
 *   2. T-30 双端对拍（1000 场）没有它做不了：客户端与服务端跑同一份指令，
 *      任何一处取整位置不同都会在某一回合的哈希上炸出来，而不是在结算时以一个
 *      莫名其妙的胜负暴露。
 *   3. 断线续战需要「从快照 + 指令」恢复，而不能依赖服务端内存。
 *
 * 哈希口径（改这里等于改协议，历史回放会全部失效）：
 *   - 字段顺序**写死**，不依赖对象键序（JS 对象键序在不同引擎/不同构造路径下会变）
 *   - 浮点一律不进来：战斗状态里本来就只有整数（HR-03）
 *   - 只哈希**会变的东西**，静态快照（属性、技能定义）由 `init` 的 configVersion 兜底
 */

import { hashSeed } from '../rng';
import { initBattle } from '../init';
import { step } from '../turn';
import type { BattleCommand, BattleInit, BattleState } from '../types';

/** 规范化序列化：字段顺序写死，不含任何依赖插入顺序的遍历 */
export function canonicalState(state: BattleState): string {
  const parts: string[] = [
    `r=${state.round}`,
    `v=${state.version}`,
    `s=${state.status}`,
    `a=${state.activeSlot.ally}`,
    `e=${state.activeSlot.enemy}`,
    `g=${state.rngCursor}`,
    `w=${state.winner ?? '-'}`,
    `x=${state.eventSeq}`,
  ];

  const units = [...state.units].sort((u, v) => (u.side === v.side ? u.slot - v.slot : u.side === 'ally' ? -1 : 1));
  for (const u of units) {
    const statuses = [...u.statuses]
      .sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0))
      .map((s) => `${s.id}:${s.remainingRounds}:${s.stacks}:${s.dotPerRound ?? 0}:${s.shield ?? 0}`)
      .join(',');

    const cds = Object.keys(u.skillCooldown)
      .sort()
      .map((k) => `${k}:${u.skillCooldown[k]}`)
      .join(',');

    const uses = Object.keys(u.skillUsesLeft)
      .sort()
      .map((k) => `${k}:${u.skillUsesLeft[k]}`)
      .join(',');

    parts.push(
      [
        u.side,
        u.slot,
        u.troops,
        u.maxTroops,
        u.alive ? 1 : 0,
        u.morale,
        u.shield,
        u.damageTakenDownBp,
        u.damageTakenUpBp,
        u.actionValue,
        u.defending ? 1 : 0,
        u.actedThisRound ? 1 : 0,
        `[${statuses}]`,
        `{${uses}}`,
        `{${cds}}`,
      ].join('|'),
    );
  }

  return parts.join('\n');
}

/** 状态哈希：FNV-1a，取 8 位十六进制。同状态必同哈希，跨平台稳定 */
export function stateHash(state: BattleState): string {
  return hashSeed(canonicalState(state)).toString(16).padStart(8, '0');
}

/** 一场战斗的完整回放记录：快照 + 指令序列 + 录制时的逐回合哈希 */
export interface ReplayRecord {
  init: BattleInit;
  commands: BattleCommand[];
  /** 录制时的逐回合哈希（round → hash）。比对时逐回合对，能直接指出是哪一回合分的叉 */
  roundHashes: Record<number, string>;
}

export interface ReplayResult {
  state: BattleState;
  roundHashes: Record<number, string>;
  steps: number;
  /** 每天战报都该有的最终哈希 */
  finalHash: string;
}

export type ReplayFailure =
  | { ok: false; reason: 'command_rejected'; step: number; round: number; detail?: string }
  | { ok: false; reason: 'round_hash_mismatch'; step: number; round: number; expected: string; actual: string }
  | { ok: false; reason: 'final_hash_mismatch'; step: number; round: number; expected: string; actual: string };

export type ReplayCheck = { ok: true; result: ReplayResult } | ReplayFailure;

/**
 * 从快照 + 指令序列复算整场战斗。
 *
 * 每一步记一次哈希、按当前回合号归档：同一回合会写多次，最后留下的就是
 * 该回合结束时的状态。不每步都存独立记录——那会让体积翻十倍，
 * 而「哪一回合分的叉」已经足够定位问题。
 */
export function replay(record: ReplayRecord): { ok: true; result: ReplayResult } | ReplayFailure {
  let state = initBattle(record.init);
  const roundHashes: Record<number, string> = {};
  roundHashes[state.round] = stateHash(state);

  for (let i = 0; i < record.commands.length; i++) {
    const cmd = record.commands[i]!;
    // 回放不是「重放录像」，是「重新算一遍」：指令必须仍然合法，否则说明规则变了
    const res = step(state, { ...cmd, expectedVersion: state.version });
    if (!res.ok) {
      return { ok: false, reason: 'command_rejected', step: i, round: state.round, detail: res.reason };
    }
    state = res.state;
    roundHashes[state.round] = stateHash(state);
  }

  return { ok: true, result: { state, roundHashes, steps: record.commands.length, finalHash: stateHash(state) } };
}

/**
 * 校验一场回放：逐回合比对哈希，再比最终哈希。
 * 返回第一个分叉点，而不是一个笼统的「不一致」——排障时差的不是一个字。
 */
export function verifyReplay(record: ReplayRecord): ReplayCheck {
  const out = replay(record);
  if (!out.ok) return out;

  const { result } = out;
  const rounds = Object.keys(record.roundHashes)
    .map(Number)
    .sort((a, b) => a - b);

  for (const round of rounds) {
    const expected = record.roundHashes[round]!;
    const actual = result.roundHashes[round];
    if (actual === undefined) {
      return { ok: false, reason: 'round_hash_mismatch', step: result.steps, round, expected, actual: '<missing>' };
    }
    if (actual !== expected) {
      return { ok: false, reason: 'round_hash_mismatch', step: result.steps, round, expected, actual };
    }
  }

  const recordedFinal = record.roundHashes[rounds[rounds.length - 1] ?? 1]!;
  if (recordedFinal !== result.finalHash) {
    return {
      ok: false,
      reason: 'final_hash_mismatch',
      step: result.steps,
      round: result.state.round,
      expected: recordedFinal,
      actual: result.finalHash,
    };
  }

  return { ok: true, result };
}
