/**
 * 编队与羁绊（T-13，FR-007 / AC-016 / AC-017）
 *
 * 最容易错的一条：5 人同阵营必须**切换**到 +15%，不是叠加成 +23%（AC-016）。
 * 这里用阈值分档实现，天然不可能叠加。
 */

import type { PrismaClient } from '@prisma/client';

import type { Faction, FormationSaveRequest, FormationSaveResponse } from '@sanguo/contracts';
import type { ConfigStore } from '@sanguo/config-schema';

import { AppError } from '../../common/app-error';
import { ulid } from '../../common/ulid';

export const SLOT_COUNT = 6;

/** 阵营羁绊分档：达到 5 人时**替换** 3 人档，不累加 */
export function factionBonusOf(maxCount: number): { threshold: number; troopPct: number; actionBarPct: number } {
  if (maxCount >= 5) return { threshold: 5, troopPct: 15, actionBarPct: 5 };
  if (maxCount >= 3) return { threshold: 3, troopPct: 8, actionBarPct: 0 };
  return { threshold: 0, troopPct: 0, actionBarPct: 0 };
}

export class FormationService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly config: ConfigStore,
  ) {}

  /** 读取编队；不存在时返回空编队（不写库，避免登录即产生垃圾行） */
  async getFormation(playerId: string, index = 0): Promise<FormationSaveResponse & { slots: (string | null)[]; leaderHeroId: string | null }> {
    const row = await this.prisma.formation.findUnique({
      where: { playerId_index: { playerId, index } },
    });

    if (!row) {
      return {
        slots: new Array(SLOT_COUNT).fill(null),
        leaderHeroId: null,
        version: 0,
        ...emptyBonus(),
      };
    }

    const slots = toSlots(row.slots);
    const bonus = await this.computeBonus(playerId, slots);
    return { slots, leaderHeroId: row.leaderHeroId, version: row.version, ...bonus };
  }

  /**
   * 保存编队。校验顺序：槽位形状 → 归属 → 主将 → 版本。
   * 顺序有意义：先报「不是你的武将」比先报「版本过期」对玩家更有用。
   */
  async save(playerId: string, index: number, body: FormationSaveRequest): Promise<FormationSaveResponse> {
    if (!Number.isInteger(index) || index < 0 || index > 4) {
      throw new AppError('BAD_REQUEST', '编队序号必须在 0–4');
    }
    if (!Array.isArray(body.slots) || body.slots.length !== SLOT_COUNT) {
      throw new AppError('BAD_REQUEST', `槽位必须为 ${SLOT_COUNT} 个`);
    }

    const slots = body.slots.map((s) => (s === null || s === '' ? null : s));
    const occupied = slots.filter((s): s is string => s !== null);
    if (new Set(occupied).size !== occupied.length) {
      throw new AppError('ILLEGAL_ACTION', '同一武将不可重复上阵');
    }

    // 归属校验：所有实例必须属于本人
    if (occupied.length > 0) {
      const rows = await this.prisma.playerHero.findMany({
        where: { id: { in: occupied } },
        select: { id: true, playerId: true, deletedAt: true },
      });
      if (rows.length !== occupied.length) {
        throw new AppError('ILLEGAL_ACTION', '包含不存在的武将');
      }
      if (rows.some((r) => r.playerId !== playerId || r.deletedAt)) {
        throw new AppError('ILLEGAL_ACTION', '包含不属于你的武将');
      }
    }

    if (body.leaderHeroId !== null && !occupied.includes(body.leaderHeroId)) {
      throw new AppError('ILLEGAL_ACTION', '主将必须在已上阵的槽位内');
    }

    const existing = await this.prisma.formation.findUnique({
      where: { playerId_index: { playerId, index } },
    });

    if (existing) {
      if (existing.version !== body.version) {
        throw new AppError('STALE_VERSION', `版本不符：请求 ${body.version}，当前 ${existing.version}`);
      }
      const updated = await this.prisma.formation.updateMany({
        where: { playerId, index, version: existing.version },
        data: { slots, leaderHeroId: body.leaderHeroId, version: { increment: 1 } },
      });
      if (updated.count === 0) throw new AppError('STALE_VERSION', '并发写入冲突');
    } else {
      await this.prisma.formation.create({
        data: { id: ulid(), playerId, index, slots, leaderHeroId: body.leaderHeroId, version: 1 },
      });
    }

    const bonus = await this.computeBonus(playerId, slots);
    const after = await this.prisma.formation.findUnique({
      where: { playerId_index: { playerId, index } },
    });
    return { version: after?.version ?? 1, ...bonus };
  }

  /** AC-017：空编队不得开战。留作战斗创建的前置校验 */
  async assertBattleReady(playerId: string, index = 0): Promise<{ slots: string[]; leaderHeroId: string | null }> {
    const f = await this.getFormation(playerId, index);
    const slots = f.slots.filter((s): s is string => s !== null);
    if (slots.length === 0) throw new AppError('ILLEGAL_ACTION', '编队为空，无法开战');
    if (slots.length < SLOT_COUNT) throw new AppError('ILLEGAL_ACTION', `上阵位不足：需 ${SLOT_COUNT} 人`);
    return { slots, leaderHeroId: f.leaderHeroId };
  }

  /** 计算阵营计数、羁绊激活与加成 */
  async computeBonus(
    playerId: string,
    slots: (string | null)[],
  ): Promise<Omit<FormationSaveResponse, 'version'>> {
    const occupied = slots.filter((s): s is string => s !== null);
    if (occupied.length === 0) return emptyBonus();

    const rows = await this.prisma.playerHero.findMany({ where: { id: { in: occupied } } });
    const templateIds = rows.map((r) => r.heroTemplateId);
    const templates = templateIds.map((id) => this.config.hero(id));

    const factionCount: Record<Faction, number> = { wei: 0, shu: 0, wu: 0, qun: 0, yi: 0 };
    for (const t of templates) factionCount[t.faction] += 1;

    const maxCount = Math.max(...Object.values(factionCount));
    const factionBonus = factionBonusOf(maxCount);

    // 羁绊：只要名单里有任意一员在场就列出（未集满显示为未激活，让玩家看见缺口），
    // 名单内全员在场才置 active（AC: 五虎上将）
    const present = new Set(templateIds);
    const bonds = this.config
      .allBonds()
      .filter((b) => b.memberHeroIds.some((m) => present.has(m)))
      .map((b) => {
        const active = b.memberHeroIds.every((m) => present.has(m));
        return { bondId: b.id, name: b.name, active, bonus: b.bonusText };
      });

    void playerId;
    return { bonds, factionCount, factionBonus };
  }
}

function toSlots(raw: unknown): (string | null)[] {
  if (!Array.isArray(raw)) return new Array(SLOT_COUNT).fill(null);
  const arr = raw.map((v) => (typeof v === 'string' ? v : null));
  while (arr.length < SLOT_COUNT) arr.push(null);
  return arr.slice(0, SLOT_COUNT);
}

function emptyBonus(): { bonds: never[]; factionCount: Record<Faction, number>; factionBonus: ReturnType<typeof factionBonusOf> } {
  return {
    bonds: [],
    factionCount: { wei: 0, shu: 0, wu: 0, qun: 0, yi: 0 },
    factionBonus: factionBonusOf(0),
  };
}
