/**
 * 地图与解锁（T-18，FR-002 / AC-003 / AC-004）
 *
 * 解锁规则：本关的所有前置关卡都已首通。
 * 循环依赖在配置期就被 content:verify 拦下（AC-004），运行期不再重复检测。
 */

import type { PrismaClient } from '@prisma/client';

import type { Chapter, StageNode } from '@sanguo/contracts';
import type { ConfigStore } from '@sanguo/config-schema';

import { AppError } from '../../common/app-error';

export interface MapView {
  chapters: Chapter[];
  currentStageId: string;
}

export class StageService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly config: ConfigStore,
  ) {}

  async listMap(playerId: string): Promise<MapView> {
    const progress = await this.prisma.stageProgress.findMany({ where: { playerId } });
    const cleared = new Set(progress.filter((p) => p.firstClearAt !== null).map((p) => p.stageId));
    const starsOf = new Map(progress.map((p) => [p.stageId, p.stars]));

    const chapterIds = [...new Set(this.config.allStages().map((s) => s.chapterId))].sort();

    const chapters: Chapter[] = chapterIds.map((chapterId) => {
      const stages = this.config.stagesOfChapter(chapterId);
      const nodes: StageNode[] = stages.map((s) => {
        const missing = s.unlockAfter.filter((d) => !cleared.has(d));
        const unlocked = missing.length === 0;
        return {
          stageId: s.id,
          unlocked,
          stars: starsOf.get(s.id) ?? 0,
          firstClear: cleared.has(s.id),
          ...(unlocked ? {} : { lockReason: `需通关 ${missing.join('、')}` }),
        };
      });
      return {
        chapterId,
        regionId: stages[0]?.regionId ?? '',
        title: chapterId,
        nodes,
      };
    });

    return { chapters, currentStageId: this.currentStageId(cleared) };
  }

  /** 当前可推进的关卡：按章节与序号，第一个未首通且已解锁的 */
  async getCurrentStage(playerId: string): Promise<string> {
    const progress = await this.prisma.stageProgress.findMany({ where: { playerId } });
    const cleared = new Set(progress.filter((p) => p.firstClearAt !== null).map((p) => p.stageId));
    return this.currentStageId(cleared);
  }

  /** 开战前置：关卡存在且已解锁（AC-003 的负向分支） */
  async assertUnlocked(playerId: string, stageId: string): Promise<void> {
    const stage = this.config.stage(stageId);
    const progress = await this.prisma.stageProgress.findMany({
      where: { playerId, stageId: { in: stage.unlockAfter } },
    });
    const cleared = new Set(progress.filter((p) => p.firstClearAt !== null).map((p) => p.stageId));
    const missing = stage.unlockAfter.filter((d) => !cleared.has(d));
    if (missing.length > 0) {
      throw new AppError('ILLEGAL_ACTION', `关卡未解锁，需先通关 ${missing.join('、')}`);
    }
  }

  private currentStageId(cleared: Set<string>): string {
    const stages = this.config.allStages().sort((a, b) =>
      a.chapterId === b.chapterId ? a.order - b.order : a.chapterId.localeCompare(b.chapterId),
    );
    for (const s of stages) {
      if (cleared.has(s.id)) continue;
      const unlocked = s.unlockAfter.every((d) => cleared.has(d));
      if (unlocked) return s.id;
    }
    return stages[stages.length - 1]?.id ?? '';
  }
}
