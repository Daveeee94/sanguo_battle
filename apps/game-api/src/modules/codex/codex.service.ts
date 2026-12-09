/**
 * 图鉴与史演双轨（T-16，FR-013 / AC-024）
 *
 * 解锁规则（确定性，可测）：
 *   - 拥有该武将 → 解锁「史」
 *   - 该武将任一实例达到 30 级 → 解锁「演义」
 *
 * 未解锁的轨道**不返回正文**（AC-046）：不是前端隐藏，是接口就不给。
 */

import type { PrismaClient } from '@prisma/client';

import type { CodexEntryView, CodexTrack } from '@sanguo/contracts';
import type { ConfigStore } from '@sanguo/config-schema';

import { AppError } from '../../common/app-error';
import { ulid } from '../../common/ulid';

export const ROMANCE_UNLOCK_LEVEL = 30;

export interface CodexListItem {
  entryId: string;
  heroTemplateId: string;
  name: string;
  unlockedTracks: CodexTrack[];
  collected: boolean;
}

export class CodexService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly config: ConfigStore,
  ) {}

  /**
   * 按当前持有情况补齐解锁记录（幂等）。
   * 放在读路径上而不是写钩子里：解锁是派生态，不占用养成/招募的事务，
   * 且历史数据也能自然补齐。
   */
  async syncUnlocks(playerId: string): Promise<void> {
    const heroes = await this.prisma.playerHero.findMany({
      where: { playerId, deletedAt: null },
      select: { heroTemplateId: true, level: true },
    });
    const bestLevel = new Map<string, number>();
    for (const h of heroes) {
      bestLevel.set(h.heroTemplateId, Math.max(bestLevel.get(h.heroTemplateId) ?? 0, h.level));
    }

    for (const entry of this.config.allCodex()) {
      const lv = bestLevel.get(entry.heroTemplateId);
      if (lv === undefined) continue;

      await this.ensure(playerId, entry.entryId, 'historical');
      if (lv >= ROMANCE_UNLOCK_LEVEL) {
        await this.ensure(playerId, entry.entryId, 'romance');
      }
    }
  }

  private async ensure(playerId: string, entryId: string, track: CodexTrack): Promise<void> {
    await this.prisma.codexUnlock.upsert({
      where: { playerId_entryId_track: { playerId, entryId, track } },
      update: {},
      create: { id: ulid(), playerId, entryId, track, unlockedAt: new Date() },
    });
  }

  async list(playerId: string): Promise<{ items: CodexListItem[]; completionRate: number }> {
    await this.syncUnlocks(playerId);

    const unlocks = await this.prisma.codexUnlock.findMany({ where: { playerId } });
    const byEntry = new Map<string, CodexTrack[]>();
    for (const u of unlocks) {
      const arr = byEntry.get(u.entryId) ?? [];
      arr.push(u.track as CodexTrack);
      byEntry.set(u.entryId, arr);
    }

    const all = this.config.allCodex();
    const items: CodexListItem[] = all.map((e) => {
      const tracks = byEntry.get(e.entryId) ?? [];
      return {
        entryId: e.entryId,
        heroTemplateId: e.heroTemplateId,
        name: e.name,
        unlockedTracks: tracks,
        collected: tracks.length > 0,
      };
    });

    const totalTracks = all.length * 2;
    const unlockedTracks = items.reduce((s, i) => s + i.unlockedTracks.length, 0);
    const completionRate = totalTracks === 0 ? 0 : Number((unlockedTracks / totalTracks).toFixed(4));

    return { items, completionRate };
  }

  /** AC-024：两轨独立判定，未解锁轨道返回 null 正文 */
  async detail(playerId: string, entryId: string): Promise<CodexEntryView> {
    const entry = this.config.codexEntry(entryId);
    await this.syncUnlocks(playerId);

    const unlocks = await this.prisma.codexUnlock.findMany({ where: { playerId, entryId } });
    const unlockedSet = new Set(unlocks.map((u) => u.track));

    const view = (track: CodexTrack): { unlocked: boolean; text: string | null; source: string } => {
      const unlocked = unlockedSet.has(track);
      const t = entry[track];
      return { unlocked, text: unlocked ? t.text : null, source: t.source };
    };

    const hero = this.config.allHeroes().find((h) => h.id === entry.heroTemplateId);
    const bonds = (hero?.bondIds ?? []).map((bid) => {
      const b = this.config.bond(bid);
      return { bondId: b.id, name: b.name };
    });

    return {
      entryId: entry.entryId,
      tracks: { historical: view('historical'), romance: view('romance') },
      bonds,
    };
  }

  /** 收集度边界：条目不存于配置时报 NOT_FOUND 而不是返回空壳 */
  async assertEntryExists(entryId: string): Promise<void> {
    try {
      this.config.codexEntry(entryId);
    } catch {
      throw new AppError('NOT_FOUND', `图鉴条目不存在: ${entryId}`);
    }
  }
}
