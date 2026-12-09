import { describe, expect, it } from 'vitest';

import {
  ConfigError,
  ContentBundleSchema,
  COUNTER_COEFFICIENTS,
  createConfigStore,
  validateContent,
} from './index';

/** 最小合法配置，逐用例按需破坏 */
function fixture(): Record<string, unknown> {
  return {
    version: 'cfg-2026-12-09.1',
    heroes: [
      {
        id: 'guanyu',
        name: '关羽',
        rarity: 'SSR',
        faction: 'shu',
        arm: 'spear',
        role: '猛将',
        base: { force: 96, command: 92, intellect: 75, speed: 78, troops: 9800 },
        growth: { force: 3, command: 3, intellect: 2, speed: 2, troops: 180 },
        aptitude: { spear: 'S', cavalry: 'A', bow: 'B', strategy: 'C', siege: 'C', exotic: 'C' },
        skillIds: ['atk_basic', 'guanyu_a', 'guanyu_b'],
        bondIds: ['taoyuan'],
        source: '常驻招募',
      },
      {
        id: 'zhaoyun',
        name: '赵云',
        rarity: 'SSR',
        faction: 'shu',
        arm: 'cavalry',
        role: '游骑',
        base: { force: 94, command: 88, intellect: 78, speed: 92, troops: 9400 },
        growth: { force: 3, command: 2, intellect: 2, speed: 3, troops: 170 },
        aptitude: { spear: 'A', cavalry: 'S', bow: 'B', strategy: 'C', siege: 'C', exotic: 'C' },
        skillIds: ['atk_basic', 'guanyu_a', 'guanyu_b'],
        bondIds: ['taoyuan'],
        source: '主线第 4 章',
      },
    ],
    skills: [
      {
        id: 'atk_basic', name: '普攻', kind: 'physical', target: 'active',
        moraleCost: 0, maxUses: 0, effects: [{ type: 'damage', power: 10000 }],
      },
      {
        id: 'guanyu_a', name: '青龙偃月', kind: 'physical', target: 'active',
        moraleCost: 1, maxUses: 2, effects: [{ type: 'damage', power: 18000 }],
      },
      {
        id: 'guanyu_b', name: '武圣', kind: 'physical', target: 'active',
        moraleCost: 2, maxUses: 1, effects: [{ type: 'damage', power: 22000 }],
      },
      {
        id: 'heal_all', name: '青囊', kind: 'heal', target: 'all_ally',
        moraleCost: 1, maxUses: 2, effects: [{ type: 'heal', power: 2500 }],
      },
    ],
    statuses: [
      { id: 'burn', name: '灼烧', kind: 'dot', duration: 3, maxStacks: 1, dotBase: 'caster_force', dotPct: 800 },
    ],
    stages: [
      {
        id: 'ch1_01', chapterId: 'ch1', regionId: 'sili', name: '黄巾初阵', order: 1, kind: 'story',
        waves: [{ enemies: [{ heroTemplateId: 'guanyu', level: 5 }] }],
        staminaCost: 6, recommendedPower: 1200, unlockAfter: [],
        firstClearRewards: [], drops: [],
      },
      {
        id: 'ch1_02', chapterId: 'ch1', regionId: 'sili', name: '长社夜袭', order: 2, kind: 'story',
        waves: [{ enemies: [{ heroTemplateId: 'guanyu', level: 6 }] }],
        staminaCost: 6, recommendedPower: 1600, unlockAfter: ['ch1_01'],
        firstClearRewards: [], drops: [],
      },
    ],
    bonds: [
      { id: 'taoyuan', name: '桃园结义', memberHeroIds: ['guanyu', 'zhaoyun'], bonusText: '+8%' },
    ],
    pools: [
      {
        id: 'standard', name: '招贤馆', costAssetId: 'recruit_ticket', costPerPull: 1,
        rates: [
          { rarity: 'R', rate: 6000 },
          { rarity: 'SR', rate: 3000 },
          { rarity: 'SSR', rate: 1000 },
        ],
        pityThreshold: 60, pityGroupId: 'standard', heroIds: ['guanyu'],
      },
    ],
    codex: [
      {
        entryId: 'guanyu',
        heroTemplateId: 'guanyu',
        name: '关羽',
        historical: { text: '关羽字云长，河东解人也。', source: '三国志·蜀书·关羽传' },
        romance: { text: '身长九尺，髯长二尺。', source: '三国演义·第一回' },
      },
    ],
    counterMatrix: {
      spear: { spear: 1.0, cavalry: 1.5, bow: 0.7, strategy: 1.0, siege: 1.0, exotic: 1.0 },
      cavalry: { spear: 0.7, cavalry: 1.0, bow: 1.5, strategy: 1.0, siege: 1.2, exotic: 1.0 },
      bow: { spear: 1.5, cavalry: 0.7, bow: 1.0, strategy: 1.0, siege: 1.0, exotic: 1.2 },
      strategy: { spear: 1.0, cavalry: 1.0, bow: 1.0, strategy: 1.0, siege: 1.5, exotic: 0.8 },
      siege: { spear: 1.2, cavalry: 0.8, bow: 1.0, strategy: 0.7, siege: 1.0, exotic: 1.0 },
      exotic: { spear: 1.0, cavalry: 1.0, bow: 0.8, strategy: 1.4, siege: 1.0, exotic: 1.0 },
    },
  };
}

describe('T-07 · 配置 Schema 与跨表校验', () => {
  it('合法配置通过校验', () => {
    const r = validateContent(fixture());
    expect(r.issues).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.bundle?.version).toBe('cfg-2026-12-09.1');
  });

  it('版本号格式不符直接拒绝', () => {
    const f = fixture();
    f.version = '2026-12-09';
    const r = validateContent(f);
    expect(r.ok).toBe(false);
    expect(r.issues.some((i) => i.path.includes('version'))).toBe(true);
  });

  it('技能引用不存在时报错并给出路径', () => {
    const f = fixture();
    (f.heroes as any)[0].skillIds[1] = 'not_exist';
    const r = validateContent(f);
    expect(r.ok).toBe(false);
    expect(r.issues[0]?.path).toBe('heroes[0].skillIds[1]');
  });

  it('解锁依赖成环时报错并打印环路径（TC-006）', () => {
    const f = fixture();
    (f.stages as any)[0].unlockAfter = ['ch1_02'];
    const r = validateContent(f);
    expect(r.ok).toBe(false);
    const cyc = r.issues.find((i) => i.message.includes('成环'));
    expect(cyc).toBeDefined();
    expect(cyc!.message).toContain('ch1_01');
  });

  it('概率总和不是 10000 时拒绝（NFR-010）', () => {
    const f = fixture();
    (f.pools as any)[0].rates[2].rate = 1500;
    const r = validateContent(f);
    expect(r.ok).toBe(false);
    expect(r.issues[0]?.message).toContain('10000');
  });

  it('克制系数只允许六档，1.3 被拒（ADR-027）', () => {
    const f = fixture();
    (f.counterMatrix as any).exotic.strategy = 1.3;
    const r = validateContent(f);
    expect(r.ok).toBe(false);
  });

  it('适性缺一档时不通过（六兵种必须齐全）', () => {
    const f = fixture();
    delete (f.heroes as any)[0].aptitude.exotic;
    expect(ContentBundleSchema.safeParse(f).success).toBe(false);
  });

  it('关卡敌人引用不存在的武将时报错', () => {
    const f = fixture();
    (f.stages as any)[0].waves[0].enemies[0].heroTemplateId = 'ghost';
    const r = validateContent(f);
    expect(r.ok).toBe(false);
    expect(r.issues[0]?.path).toContain('enemies');
  });

  it('设置了保底却无 SSR 概率时拒绝', () => {
    const f = fixture();
    (f.pools as any)[0].rates = [
      { rarity: 'R', rate: 7000 },
      { rarity: 'SR', rate: 3000 },
    ];
    const r = validateContent(f);
    expect(r.ok).toBe(false);
    expect(r.issues.some((i) => i.message.includes('保底'))).toBe(true);
  });
});

describe('T-09 · ConfigStore', () => {
  it('按 id 取值，取不到抛 ConfigError', () => {
    const store = createConfigStore(ContentBundleSchema.parse(fixture()));
    expect(store.hero('guanyu').name).toBe('关羽');
    expect(() => store.hero('nobody')).toThrow(ConfigError);
  });

  it('异→策 克制为 1.4（六档中的特殊档）', () => {
    const store = createConfigStore(ContentBundleSchema.parse(fixture()));
    expect(store.counterOf('exotic', 'strategy')).toBe(1.4);
    expect(store.counterOf('spear', 'cavalry')).toBe(1.5);
    expect(store.counterOf('spear', 'bow')).toBe(0.7);
  });

  it('章节内关卡按 order 升序', () => {
    const store = createConfigStore(ContentBundleSchema.parse(fixture()));
    expect(store.stagesOfChapter('ch1').map((s) => s.id)).toEqual(['ch1_01', 'ch1_02']);
  });

  it('六档常量与矩阵取值集合一致', () => {
    const set = new Set<number>(COUNTER_COEFFICIENTS as readonly number[]);
    expect(set.size).toBe(6);
    expect([...set].sort()).toEqual([0.7, 0.8, 1, 1.2, 1.4, 1.5]);
  });
});
