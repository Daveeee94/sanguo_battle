/**
 * 服务端配置加载（docs/06 T-09）
 *
 * 职责：读磁盘 → 严格校验 → 比对清单版本 → 产出 ConfigStore。
 * 纯逻辑在 @sanguo/config-schema 的 loader 里，这里只负责 IO 与启动期兜底。
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  ContentManifestSchema,
  ConfigStore,
  createConfigStore,
  parseContentOrThrow,
} from '@sanguo/config-schema';

export interface LoadedContent {
  store: ConfigStore;
  manifest: { contentVersion: string; builtAt: string; files: { path: string; sha256: string; bytes: number }[] };
}

/**
 * @param distDir 打包产物目录，通常为 `<repo>/content/dist`
 * @throws 配置非法、清单缺失、版本不一致时抛错——启动期失败优于运行期出错
 */
export function loadContentFromDist(distDir: string): LoadedContent {
  const bundlePath = join(distDir, 'bundle.json');
  const manifestPath = join(distDir, 'manifest.json');

  const bundleRaw: unknown = JSON.parse(readFileSync(bundlePath, 'utf8'));
  const manifest = ContentManifestSchema.parse(JSON.parse(readFileSync(manifestPath, 'utf8')));

  // 严格校验 + 跨表一致性
  const bundle = parseContentOrThrow(bundleRaw);

  // 清单与包版本必须一致，否则说明打包产物被单独替换过
  if (bundle.version !== manifest.contentVersion) {
    throw new Error(
      `配置版本与清单不一致：bundle=${bundle.version} manifest=${manifest.contentVersion}`,
    );
  }

  return { store: createConfigStore(bundle), manifest };
}
