import { describe, expect, it } from 'vitest';

import {
  applyShield,
  absorbByShield,
  combineDownBp,
  computeDamage,
  computeHeal,
  defenseReductionBp,
} from './formula';
import { DEFAULT_RULES, MORALE_COST, resolveRules } from './rules';
import { DeterministicRng, hashSeed } from './rng';
import type { Arm } from './types';

/** 六档矩阵（与 PRD 原表一致，含 1.4） */
const MATRIX: Record<Arm, Record<Arm, number>> = {
  spear: { spear: 1.0, cavalry: 1.5, bow: 0.7, strategy: 1.0, siege: 1.0, exotic: 1.0 },
  cavalry: { spear: 0.7, cavalry: 1.0, bow: 1.5, strategy: 1.0, siege: 1.2, exotic: 1.0 },
  bow: { spear: 1.5, cavalry: 0.7, bow: 1.0, strategy: 1.0, siege: 1.0, exotic: 1.2 },
  strategy: { spear: 1.0, cavalry: 1.0, bow: 1.0, strategy: 1.0, siege: 1.5, exotic: 0.8 },
  siege: { spear: 1.2, cavalry: 0.8, bow: 1.0, strategy: 0.7, siege: 1.0, exotic: 1.0 },
  exotic: { spear: 1.0, cavalry: 1.0, bow: 0.8, strategy: 1.4, siege: 1.0, exotic: 1.0 },
};

/** 关羽（枪 S，武力 96）打赵云（统率 88，骑） */
function guanyuVsZhaoyun(overrides: Partial<Parameters<typeof computeDamage>[0]> = {}) {
  return computeDamage({
    attacker: { force: 96, intellect: 75 },
    defender: { command: 88, intellect: 78 },
    skill: { kind: 'physical', power: 18000 },
    attackerArm: 'spear',
    defenderArm: 'cavalry',
    counterMatrix: MATRIX,
    aptitudeBp: 10000,
    critBp: 10000,
    varianceBp: 10000,
    rules: DEFAULT_RULES,
    ...overrides,
  });
}

describe('T-20 · 规则常量', () => {
  it('关键常量与已签裁决一致', () => {
    expect(DEFAULT_RULES.maxRound).toBe(30);
    expect(DEFAULT_RULES.moraleMax).toBe(5);
    expect(DEFAULT_RULES.moralePerRound).toBe(1);
    expect(DEFAULT_RULES.critMultiplierBp).toBe(15000);
    expect(DEFAULT_RULES.damageFloor).toBe(1);
    expect(DEFAULT_RULES.shieldMode).toBe('highest');
    expect(MORALE_COST).toEqual({ basic: 0, activeA: 1, activeB: 2, awaken: 5 });
  });

  it('快照可覆盖规则，且不影响默认值（版本化前提）', () => {
    const custom = resolveRules({ maxRound: 20 });
    expect(custom.maxRound).toBe(20);
    expect(DEFAULT_RULES.maxRound).toBe(30);
  });
});

describe('T-21 · 确定性随机', () => {
  it('同种子产生完全相同的 1000 个数', () => {
    const a = new DeterministicRng('battle-001');
    const b = new DeterministicRng('battle-001');
    const seqA = Array.from({ length: 1000 }, () => a.nextUint32());
    const seqB = Array.from({ length: 1000 }, () => b.nextUint32());
    expect(seqA).toEqual(seqB);
  });

  it('不同种子序列不同', () => {
    const a = new DeterministicRng('seed-a');
    const b = new DeterministicRng('seed-b');
    const sa = Array.from({ length: 32 }, () => a.nextUint32());
    const sb = Array.from({ length: 32 }, () => b.nextUint32());
    expect(sa).not.toEqual(sb);
  });

  it('游标随消耗递增，且可从游标快进复现（断线续战）', () => {
    const rng = new DeterministicRng('battle-002');
    const first = Array.from({ length: 10 }, () => rng.nextUint32());
    expect(rng.cursor).toBe(10);

    // 从游标 10 继续，应与直接续跑一致
    const resumed = new DeterministicRng('battle-002', 10);
    const nextFromOriginal = Array.from({ length: 5 }, () => rng.nextUint32());
    const nextFromResume = Array.from({ length: 5 }, () => resumed.nextUint32());
    expect(nextFromResume).toEqual(nextFromOriginal);
    expect(first).toHaveLength(10);
  });

  it('nextInt 落在闭区间内；chanceBp 边界确定', () => {
    const rng = new DeterministicRng('battle-003');
    for (let i = 0; i < 500; i++) {
      const v = rng.nextInt(1, 6);
      expect(v).toBeGreaterThanOrEqual(1);
      expect(v).toBeLessThanOrEqual(6);
    }
    expect(rng.chanceBp(0)).toBe(false);
    expect(rng.chanceBp(10000)).toBe(true);
  });

  it('种子哈希跨平台稳定（FNV-1a 固定值）', () => {
    expect(hashSeed('')).toBe(0x811c9dc5);
    expect(hashSeed('a')).toBe(hashSeed('a'));
    expect(hashSeed('a')).not.toBe(hashSeed('b'));
  });
});

describe('T-23 · 伤害流水线（ADR-027）', () => {
  it('关羽青龙偃月打赵云 = 233（与裁决推演一致）', () => {
    expect(guanyuVsZhaoyun()).toBe(233);
  });

  it('随机浮动 ±5% 得到 221–245 区间', () => {
    expect(guanyuVsZhaoyun({ varianceBp: 9500 })).toBe(221);
    expect(guanyuVsZhaoyun({ varianceBp: 10500 })).toBe(245);
  });

  it('暴击只乘一次：1.5 倍，不是 2.25 倍', () => {
    const normal = guanyuVsZhaoyun();
    const crit = guanyuVsZhaoyun({ critBp: 15000 });
    expect(crit).toBe(350); // 233 × 1.5 = 349.5 → 350
    expect(crit).not.toBe(Math.floor(normal * 2.25));
  });

  it('克制倍率来自矩阵，且 1.4 档存在（异→策）', () => {
    const base = {
      attacker: { force: 100, intellect: 100 },
      defender: { command: 0, intellect: 0 },
      skill: { kind: 'physical' as const, power: 10000 },
      counterMatrix: MATRIX,
      aptitudeBp: 10000,
      critBp: 10000,
      varianceBp: 10000,
      rules: DEFAULT_RULES,
    };
    const normal = computeDamage({ ...base, attackerArm: 'spear', defenderArm: 'spear' });
    const counter = computeDamage({ ...base, attackerArm: 'exotic', defenderArm: 'strategy' });
    expect(normal).toBe(100);
    expect(counter).toBe(140);
  });

  it('适性影响伤害：S 100% vs C 75%', () => {
    const s = guanyuVsZhaoyun({ aptitudeBp: 10000 });
    const c = guanyuVsZhaoyun({ aptitudeBp: 7500 });
    expect(s).toBe(233);
    expect(c).toBe(175); // 233.45 × 0.75 = 175.09 → 175
  });

  it('同层减伤乘算而非加算（防无敌坦克）', () => {
    // 10% 与 40% 两段：乘算剩 54%（等效减伤 46%），加算是 50%
    expect(combineDownBp([1000, 4000])).toBe(4600);
    const multiplied = guanyuVsZhaoyun({ damageTakenDownBp: combineDownBp([1000, 4000]) });
    const added = guanyuVsZhaoyun({ damageTakenDownBp: 5000 });
    expect(multiplied).toBeGreaterThan(added);
  });

  it('减伤叠加到极限也不归零：伤害下限为 1', () => {
    const v = guanyuVsZhaoyun({ damageTakenDownBp: 10000 });
    expect(v).toBe(DEFAULT_RULES.damageFloor);
  });

  it('统率减伤符合 v/(v+800)：统率 800 时减伤 50%', () => {
    expect(defenseReductionBp(800, DEFAULT_RULES)).toBe(5000);
    expect(defenseReductionBp(0, DEFAULT_RULES)).toBe(0);
  });

  it('谋略伤害用智力与谋防（智力）', () => {
    const phys = computeDamage({
      attacker: { force: 96, intellect: 75 },
      defender: { command: 88, intellect: 78 },
      skill: { kind: 'physical', power: 10000 },
      attackerArm: 'spear',
      defenderArm: 'cavalry',
      counterMatrix: MATRIX,
      aptitudeBp: 10000,
      critBp: 10000,
      varianceBp: 10000,
      rules: DEFAULT_RULES,
    });
    const magic = computeDamage({
      attacker: { force: 96, intellect: 75 },
      defender: { command: 88, intellect: 78 },
      skill: { kind: 'strategic', power: 10000 },
      attackerArm: 'spear',
      defenderArm: 'cavalry',
      counterMatrix: MATRIX,
      aptitudeBp: 10000,
      critBp: 10000,
      varianceBp: 10000,
      rules: DEFAULT_RULES,
    });
    expect(magic).toBeLessThan(phys); // 智力 75 < 武力 96
  });
});

describe('T-23 · 治疗与护盾（ADR-026 / ADR-027）', () => {
  it('治疗按施法者最大兵力，不吃暴击', () => {
    expect(computeHeal(6000, 2500)).toBe(1500);
  });

  it('流血下治疗效率减半', () => {
    expect(computeHeal(6000, 2500, 5000)).toBe(750);
  });

  it('护盾取最高，不叠加', () => {
    expect(applyShield(500, 300)).toBe(500);
    expect(applyShield(500, 800)).toBe(800);
  });

  it('护盾先抵扣伤害，溢出部分才进兵力', () => {
    expect(absorbByShield(200, 500)).toEqual({ damage: 0, shield: 300 });
    expect(absorbByShield(600, 500)).toEqual({ damage: 100, shield: 0 });
    expect(absorbByShield(100, 0)).toEqual({ damage: 100, shield: 0 });
  });
});
