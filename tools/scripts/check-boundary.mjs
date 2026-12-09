#!/usr/bin/env node
/**
 * battle-core 依赖方向守卫（docs/00 HR-02 / docs/06 T-06）
 *
 * 为什么不用 eslint 规则：
 *   eslint 的 no-restricted-imports 只能管 import 语句，管不了 require()、
 *   也管不了「代码里出现 Date.now / Math.random」这类同构杀手。
 *   这里一次扫完两类问题，且报错信息直接说明「为什么不行」。
 *
 * 用法：
 *   node tools/scripts/check-boundary.mjs            # 检查 packages/battle-core
 *   node tools/scripts/check-boundary.mjs <dir>      # 检查指定目录
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = process.cwd();
const TARGET = process.argv[2] ?? 'packages/battle-core/src';

/** 禁止导入的模块：引擎、平台、服务端运行时、宿主应用 */
const FORBIDDEN_MODULES = [
  { test: (m) => m === 'cc' || m.startsWith('cc/'), why: 'Cocos 引擎（客户端专用，破坏同构）' },
  { test: (m) => m.startsWith('node:'), why: 'Node 内置模块（battle-core 必须能在浏览器跑）' },
  {
    test: (m) =>
      [
        'fs', 'path', 'crypto', 'os', 'child_process', 'http', 'https', 'net',
        'stream', 'buffer', 'worker_threads', 'process', 'url', 'util', 'zlib',
      ].includes(m),
    why: 'Node 内置模块（battle-core 必须能在浏览器跑）',
  },
  { test: (m) => m === 'express' || m.startsWith('@nestjs/'), why: '服务端框架（编排层职责）' },
  { test: (m) => m.startsWith('@prisma/') || m === '.prisma/client', why: '数据库客户端（持久化层职责）' },
  { test: (m) => ['mysql2', 'ioredis', 'redis', 'prisma'].includes(m), why: '数据库与缓存客户端' },
  { test: (m) => m.startsWith('@sanguo/game-api') || m.startsWith('@sanguo/assistant-api'), why: '宿主应用（依赖方向必须单向：应用 → 核心）' },
];

/** 禁止出现的全局与调用：会让两端复算结果不一致，或依赖运行环境 */
const FORBIDDEN_TOKENS = [
  { re: /\bDate\.now\s*\(/g, why: 'Date.now() —— 时间必须由调用方显式传入，否则两端复算不一致' },
  { re: /\bnew\s+Date\s*\(\s*\)/g, why: 'new Date() 无参 —— 同 Date.now()' },
  { re: /\bMath\.random\s*\(/g, why: 'Math.random() —— 必须用确定性 RNG（种子 + 游标）' },
  { re: /\bperformance\.now\s*\(/g, why: 'performance.now() —— 依赖运行环境' },
  { re: /\bwindow\b/g, why: 'window —— 浏览器全局，Node 侧不存在' },
  { re: /\bdocument\b/g, why: 'document —— 浏览器全局' },
  { re: /\bprocess\s*\./g, why: 'process —— Node 全局' },
  { re: /\blocalStorage\b/g, why: 'localStorage —— 浏览器存储' },
];

/**
 * 只剥注释：import 路径本身是字符串字面量，必须在保留字符串的前提下匹配。
 * 早期版本先剥字符串再找 import，导致 `from 'cc'` 被抹成 `from ''` 而漏检。
 */
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

/** 剥注释 + 字符串：用于扫危险全局，避免字符串里出现 "Date.now" 就误报 */
function stripNoise(src) {
  return stripComments(src)
    .replace(/'(?:[^'\\]|\\.)*'/g, "''")
    .replace(/"(?:[^"\\]|\\.)*"/g, '""')
    .replace(/`(?:[^`\\]|\\.)*`/g, '``');
}

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (p.endsWith('.ts') || p.endsWith('.tsx') || p.endsWith('.mts')) out.push(p);
  }
  return out;
}

const IMPORT_RE = /(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"]([^'"]+)['"]/g;

const violations = [];
let scanned = 0;

for (const file of walk(join(ROOT, TARGET))) {
  scanned++;
  const raw = readFileSync(file, 'utf8');
  const codeForImport = stripComments(raw); // 保留字符串，才能读到模块路径
  const code = stripNoise(raw);             // 剥掉字符串，扫全局更准
  const rel = relative(ROOT, file).replace(/\\/g, '/');

  for (const m of codeForImport.matchAll(IMPORT_RE)) {
    const mod = m[1];
    const hit = FORBIDDEN_MODULES.find((r) => r.test(mod));
    if (hit) {
      violations.push({ file: rel, rule: 'forbidden-import', detail: `"${mod}" —— ${hit.why}` });
    }
  }

  for (const t of FORBIDDEN_TOKENS) {
    const found = code.match(t.re);
    if (found) {
      violations.push({ file: rel, rule: 'forbidden-global', detail: `${found[0]} —— ${t.why}` });
    }
  }
}

if (scanned === 0) {
  console.error(`[boundary] 没有扫到任何 .ts 文件：${TARGET} 不存在或为空`);
  process.exit(2);
}

if (violations.length > 0) {
  console.error(`[boundary] 发现 ${violations.length} 处越界（扫描 ${scanned} 个文件）`);
  for (const v of violations) {
    console.error(`  ✗ ${v.file}  [${v.rule}]  ${v.detail}`);
  }
  console.error('\nbattle-core 必须零引擎、零 IO、零环境依赖（docs/00 HR-02）。');
  process.exit(1);
}

console.log(`[boundary] ok —— ${scanned} 个文件无越界`);
