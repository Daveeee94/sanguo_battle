#!/usr/bin/env node
/**
 * 配置管线 CLI（docs/06 T-08）
 *
 *   tsx tools/content-pipeline/src/cli.ts verify    # 校验 content/ 下的策划表
 *   tsx tools/content-pipeline/src/cli.ts build     # 校验并打包到 content/dist/
 *
 * 退出码：0 通过 / 1 校验失败 / 2 用法或 IO 错误。
 * 这两个命令是 06 里配置相关 Task 的验收入口，必须能拦住错误配置。
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

// 用相对路径而非包名：tsx 直接跑 TS 时，node_modules 里的 TS 入口解析不稳定，
// 相对路径最可预测（包名导入留给 tsc / 打包后的产物）。
import { ContentManifestSchema, validateContent } from '../../../packages/config-schema/src/index';

const SRC_FILES = [
  'heroes.json',
  'skills.json',
  'statuses.json',
  'stages.json',
  'bonds.json',
  'pools.json',
  'codex.json',
  'counter-matrix.json',
] as const;

interface RawBundle {
  version?: string;
  [k: string]: unknown;
}

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

function sha256(buf: Buffer | string): string {
  return createHash('sha256').update(buf).digest('hex');
}

/** 把分散的策划表合并成一个 ContentBundle 形状 */
function assemble(srcDir: string): { raw: RawBundle; fileHashes: { path: string; sha256: string; bytes: number }[] } {
  const metaPath = join(srcDir, 'meta.json');
  if (!existsSync(metaPath)) {
    console.error(`[content] 缺少 ${metaPath}`);
    process.exit(2);
  }
  const meta = readJson<{ version?: string }>(metaPath);
  if (!meta.version) {
    console.error('[content] meta.json 缺少 version');
    process.exit(2);
  }

  const fileHashes: { path: string; sha256: string; bytes: number }[] = [];
  const raw: RawBundle = { version: meta.version };

  for (const f of SRC_FILES) {
    const p = join(srcDir, f);
    if (!existsSync(p)) {
      console.error(`[content] 缺少 ${p}`);
      process.exit(2);
    }
    const buf = readFileSync(p);
    fileHashes.push({ path: f, sha256: sha256(buf), bytes: buf.byteLength });
    const key = f.replace('.json', '').replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase());
    raw[key] = JSON.parse(buf.toString('utf8'));
  }

  return { raw, fileHashes };
}

function cmdVerify(srcDir: string): number {
  const { raw } = assemble(srcDir);
  const result = validateContent(raw);

  if (!result.ok) {
    console.error(`[content] 校验失败，共 ${result.issues.length} 项：`);
    for (const i of result.issues.slice(0, 30)) {
      console.error(`  ✗ ${i.path}: ${i.message}`);
    }
    if (result.issues.length > 30) console.error(`  … 其余 ${result.issues.length - 30} 项省略`);
    return 1;
  }

  const b = result.bundle!;
  console.log(
    `[content] ok —— ${b.version}：武将 ${b.heroes.length} / 技能 ${b.skills.length} / 状态 ${b.statuses.length} / 关卡 ${b.stages.length} / 羁绊 ${b.bonds.length} / 卡池 ${b.pools.length}`,
  );
  return 0;
}

function cmdBuild(srcDir: string, outDir: string): number {
  const { raw, fileHashes } = assemble(srcDir);
  const result = validateContent(raw);
  if (!result.ok) {
    console.error(`[content] 校验失败，拒绝打包，共 ${result.issues.length} 项：`);
    for (const i of result.issues.slice(0, 30)) {
      console.error(`  ✗ ${i.path}: ${i.message}`);
    }
    return 1;
  }

  mkdirSync(outDir, { recursive: true });
  const bundleText = JSON.stringify(result.bundle, null, 2);
  writeFileSync(join(outDir, 'bundle.json'), bundleText, 'utf8');

  const manifest = ContentManifestSchema.parse({
    contentVersion: result.bundle!.version,
    builtAt: new Date().toISOString(),
    files: [...fileHashes, { path: 'bundle.json', sha256: sha256(bundleText), bytes: Buffer.byteLength(bundleText) }],
  });
  writeFileSync(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  console.log(
    `[content] build ok —— ${manifest.contentVersion}，${manifest.files.length} 个文件，bundle ${Buffer.byteLength(bundleText)} 字节`,
  );
  return 0;
}

function main(): void {
  const [, , command, ...rest] = process.argv;
  const srcDir = resolve(rest[0] ?? 'content');
  const outDir = resolve(rest[1] ?? join(srcDir, 'dist'));

  if (command === 'verify') {
    process.exit(cmdVerify(srcDir));
  }
  if (command === 'build') {
    process.exit(cmdBuild(srcDir, outDir));
  }

  console.error('用法: tsx tools/content-pipeline/src/cli.ts <verify|build> [srcDir] [outDir]');
  process.exit(2);
}

main();
