/**
 * 史实检索（T-19，docs/03 §6）
 *
 * 语料只有几十条，用关键词打分即可，不上向量库（ADR-014）。
 * 关键约定：**零命中必须返回空**，由上层拒答——绝不"凭记忆作答"。
 */

import type { ConfigStore, CodexEntry } from '@sanguo/config-schema';

export interface RetrievedChunk {
  entryId: string;
  heroName: string;
  track: 'historical' | 'romance';
  text: string;
  source: string;
  score: number;
}

/** 武将名命中 3 分，正文命中 1 分；同分按条目顺序稳定排序 */
export function retrieve(store: ConfigStore, question: string, topN = 3): RetrievedChunk[] {
  const chunks: RetrievedChunk[] = [];

  for (const entry of store.allCodex()) {
    const nameHit = question.includes(entry.name) ? 3 : 0;
    for (const track of ['historical', 'romance'] as const) {
      const t = entry[track];
      const bodyHit = t.text.includes(question) || question.includes(t.source) ? 1 : 0;
      const score = nameHit + bodyHit;
      if (score > 0) {
        chunks.push({
          entryId: entry.entryId,
          heroName: entry.name,
          track,
          text: t.text,
          source: t.source,
          score,
        });
      }
    }
  }

  return chunks.sort((a, b) => b.score - a.score).slice(0, topN);
}

/** 从图鉴条目生成可注入上下文的片段串 */
export function formatChunks(chunks: RetrievedChunk[]): string {
  return chunks
    .map((c, i) => `[${i + 1}] ${c.heroName}（${c.track === 'historical' ? '史' : '演义'}）《${c.source}》：${c.text}`)
    .join('\n');
}

export type { CodexEntry };
