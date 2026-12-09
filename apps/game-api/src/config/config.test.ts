import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { loadContentFromDist } from './config.loader';

const DIST = join(process.cwd(), 'content', 'dist');

describe('T-09 · 服务端配置加载', () => {
  it('从 dist 加载真实配置包，版本与清单一致', () => {
    const { store, manifest } = loadContentFromDist(DIST);
    expect(store.version).toBe(manifest.contentVersion);
    expect(store.version).toMatch(/^cfg-\d{4}-\d{2}-\d{2}\.\d+$/);
  });

  it('加载后可直接查表：武将、技能、关卡、克制', () => {
    const { store } = loadContentFromDist(DIST);
    expect(store.heroCount).toBeGreaterThan(0);
    expect(store.hero('guanyu').faction).toBe('shu');
    expect(store.skill('guanyu_a').moraleCost).toBe(1);
    expect(store.stage('ch1_01').staminaCost).toBe(6);
    expect(store.counterOf('exotic', 'strategy')).toBe(1.4);
    expect(store.stagesOfChapter('ch1')[0]?.id).toBe('ch1_01');
  });

  it('清单与包版本不一致时拒绝启动', () => {
    const tmp = join(process.cwd(), '.tmp-dist-mismatch');
    mkdirSync(tmp, { recursive: true });
    try {
      writeFileSync(join(tmp, 'bundle.json'), readFileSync(join(DIST, 'bundle.json')));
      const manifest = JSON.parse(readFileSync(join(DIST, 'manifest.json'), 'utf8')) as Record<string, unknown>;
      manifest.contentVersion = 'cfg-1999-01-01.9';
      writeFileSync(join(tmp, 'manifest.json'), JSON.stringify(manifest));

      expect(() => loadContentFromDist(tmp)).toThrow(/不一致/);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
