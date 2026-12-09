/**
 * 水镜真机探针（不参与 CI）
 *
 * 用途：用真实模型跑一遍，量首字延迟与降级行为。
 * 用法：npx tsx tools/scripts/probe-assistant.ts
 *
 * 只读 apps/assistant-api/.env，不打印任何密钥片段。
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { loadContentFromDist } from '../../apps/game-api/src/config/config.loader';
import { createLlmClient } from '../../apps/assistant-api/src/llm';
import { AssistantService, type AssistantEvent } from '../../apps/assistant-api/src/service';

function loadEnv(p: string): void {
  const text = readFileSync(p, 'utf8');
  for (const line of text.split('\n')) {
    const m = /^([A-Z0-9_]+)="?([^"\n]*)"?$/.exec(line.trim());
    if (m && m[1] && process.env[m[1]] === undefined) process.env[m[1]] = m[2] ?? '';
  }
}

loadEnv(join(process.cwd(), 'apps', 'assistant-api', '.env'));

const store = loadContentFromDist(join(process.cwd(), 'content', 'dist')).store;
const llm = createLlmClient({
  baseUrl: process.env.LLM_BASE_URL ?? '',
  apiKey: process.env.LLM_API_KEY ?? '',
  timeoutMs: Number(process.env.LLM_TIMEOUT_MS ?? 8000),
});
const svc = new AssistantService(store, llm, {
  fetchFacts: async () => ({ level: 12, currentStageId: 'ch1_02', ownedHeroIds: ['guanyu', 'zhaoyun'], topPower: 12345 }),
});

const QUESTIONS = ['你好，你是谁', '关羽的青龙偃月怎么用', '关羽在三国志里怎么记载', '帮我充值 648'];

async function run(q: string): Promise<void> {
  const t0 = Date.now();
  let ttft = -1;
  let text = '';
  let intent = '';
  let degraded = false;
  const cites: string[] = [];

  for await (const e of svc.respond({ messageId: `probe-${Date.now()}`, personalize: true, playerId: 'p1', question: q }) as AsyncIterable<AssistantEvent>) {
    if (e.event === 'start') intent = (e.data as { intent: string }).intent;
    if (e.event === 'delta') {
      if (ttft < 0) ttft = Date.now() - t0;
      text += (e.data as { text: string }).text;
    }
    if (e.event === 'citation') cites.push((e.data as { source: string }).source);
    if (e.event === 'done') degraded = (e.data as { degraded: boolean }).degraded;
  }

  const total = Date.now() - t0;
  console.log(`\nQ: ${q}`);
  console.log(`  intent=${intent} ttft=${ttft}ms total=${total}ms degraded=${degraded}`);
  if (cites.length) console.log(`  citations: ${cites.join(' | ')}`);
  console.log(`  A: ${text.replace(/\n/g, ' ').slice(0, 120)}`);
}

async function main(): Promise<void> {
  for (const q of QUESTIONS) {
    await run(q);
  }
}

void main();
