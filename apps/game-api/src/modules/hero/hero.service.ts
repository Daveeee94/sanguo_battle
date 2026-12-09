/**
 * 武将与编队基础（T-12，FR-006 / AC-014 / AC-015）
 *
 * 结构上就保证「实例隔离」：player_hero 只存养成差异（等级/突破/觉醒），
 * 基础属性与成长全部从配置模板现算，不存在共享可变行，因此 AC-014 不靠代码守。
 */

import type { PrismaClient } from '@prisma/client';

import type { Arm, HeroSummary, AptitudeGrade } from '@sanguo/contracts';
import type { ConfigStore, HeroTemplate } from '@sanguo/config-schema';

import { AppError } from '../../common/app-error';
import { ulid } from '../../common/ulid';

/** 适性档位 → 属性发挥万分比（PRD：S/A/B/C = 100/92/84/75%） */
export const APTITUDE_RATE: Record<AptitudeGrade, number> = {
  S: 10000,
  A: 9200,
  B: 8400,
  C: 7500,
};

/** 突破每阶 +8%，觉醒每阶 +5%（PRD 养成线） */
const BREAKTHROUGH_PCT_PER_STAR = 800;
const AWAKEN_PCT_PER_LEVEL = 500;

export interface EffectiveStats {
  force: number;
  command: number;
  intellect: number;
  speed: number;
  troops: number;
}

/** 整数运算：基础 + 成长×(等级-1)，再乘突破/觉醒加成，最后一处取整 */
export function computeEffectiveStats(
  template: HeroTemplate,
  level: number,
  star: number,
  awaken: number,
  arm: Arm = template.arm,
): EffectiveStats {
  const grow = (base: number, per: number) => base + per * Math.max(0, level - 1);
  const raw = {
    force: grow(template.base.force, template.growth.force),
    command: grow(template.base.command, template.growth.command),
    intellect: grow(template.base.intellect, template.growth.intellect),
    speed: grow(template.base.speed, template.growth.speed),
    troops: grow(template.base.troops, template.growth.troops),
  };

  const rate =
    10000 +
    BREAKTHROUGH_PCT_PER_STAR * Math.max(0, star) +
    AWAKEN_PCT_PER_LEVEL * Math.max(0, awaken);
  const armRate = APTITUDE_RATE[template.aptitude[arm]];

  const apply = (v: number) => Math.floor((v * rate * armRate) / (10000 * 10000));
  return {
    force: apply(raw.force),
    command: apply(raw.command),
    intellect: apply(raw.intellect),
    speed: apply(raw.speed),
    troops: apply(raw.troops),
  };
}

/** 战力：整数加权，用于排序与演武匹配 */
export function computePower(s: EffectiveStats): number {
  return Math.floor((s.force * 20 + s.command * 15 + s.intellect * 15 + s.speed * 10 + s.troops) / 10);
}

export class HeroService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly config: ConfigStore,
  ) {}

  /** 发放一名武将实例（招募、首通奖励、新手赠送共用入口） */
  async grantHero(playerId: string, heroTemplateId: string): Promise<{ heroInstanceId: string; isNew: boolean }> {
    this.config.hero(heroTemplateId); // 模板不存在立即抛 ConfigError

    const existed = await this.prisma.playerHero.findFirst({
      where: { playerId, heroTemplateId, deletedAt: null },
      orderBy: { createdAt: 'asc' },
    });

    const created = await this.prisma.playerHero.create({
      data: {
        id: ulid(),
        playerId,
        heroTemplateId,
        level: 1,
        star: 0,
        awaken: 0,
        aptitude: {},
      },
    });

    return { heroInstanceId: created.id, isNew: existed === null };
  }

  /** 我的武将列表（AC-015：适性六档必须完整展示） */
  async listHeroes(playerId: string): Promise<HeroSummary[]> {
    const rows = await this.prisma.playerHero.findMany({
      where: { playerId, deletedAt: null },
      orderBy: [{ level: 'desc' }, { createdAt: 'asc' }],
    });

    return rows.map((r) => {
      const t = this.config.hero(r.heroTemplateId);
      const eff = computeEffectiveStats(t, r.level, r.star, r.awaken);
      return {
        heroInstanceId: r.id,
        heroTemplateId: t.id,
        name: t.name,
        rarity: t.rarity,
        faction: t.faction,
        arm: t.arm,
        level: r.level,
        star: r.star,
        awaken: r.awaken,
        power: computePower(eff),
        armsAptitude: t.aptitude,
      };
    });
  }

  /** 单个实例；非本人持有返回 FORBIDDEN（不泄露存在性差异） */
  async getHero(playerId: string, heroInstanceId: string): Promise<HeroSummary & { effective: EffectiveStats }> {
    const row = await this.prisma.playerHero.findUnique({ where: { id: heroInstanceId } });
    if (!row || row.deletedAt) throw new AppError('NOT_FOUND', '武将不存在');
    if (row.playerId !== playerId) throw new AppError('FORBIDDEN', '不是你的武将');

    const t = this.config.hero(row.heroTemplateId);
    const effective = computeEffectiveStats(t, row.level, row.star, row.awaken);

    return {
      heroInstanceId: row.id,
      heroTemplateId: t.id,
      name: t.name,
      rarity: t.rarity,
      faction: t.faction,
      arm: t.arm,
      level: row.level,
      star: row.star,
      awaken: row.awaken,
      power: computePower(effective),
      armsAptitude: t.aptitude,
      effective,
    };
  }

  /** 升一级（T-14 会扩展为完整养成；此处只提供 AC-014 需要的最小写路径） */
  async setLevel(playerId: string, heroInstanceId: string, level: number): Promise<void> {
    const row = await this.prisma.playerHero.findUnique({ where: { id: heroInstanceId } });
    if (!row) throw new AppError('NOT_FOUND', '武将不存在');
    if (row.playerId !== playerId) throw new AppError('FORBIDDEN', '不是你的武将');
    if (level < 1 || level > 100) throw new AppError('BAD_REQUEST', '等级越界');

    await this.prisma.playerHero.update({ where: { id: heroInstanceId }, data: { level } });
  }
}
