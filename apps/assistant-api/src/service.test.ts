import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { loadContentFromDist } from '../../game-api/src/config/config.loader';
import { CLARIFY_REPLY, INSUFFICIENT_REPLY, detectRefusal } from './guard';
import { classifyIntent } from './intent';
import { LlmTimeoutError, type LlmClient } from './llm';
import { AssistantService, splitForStream, type AssistantEvent, type PlayerFacts } from './service';

const store = loadContentFromDist(join(process.cwd(), 'content', 'dist')).store;

function collect(svc: AssistantService, input: Parameters<AssistantService['respond']>[0]): Promise<AssistantEvent[]> {
  return (async () => {
    const out: AssistantEvent[] = [];
    for await (const e of svc.respond(input)) out.push(e);
    return out;
  })();
}

function textOf(events: AssistantEvent[]): string {
  return events.filter((e) => e.event === 'delta').map((e) => (e as { data: { text: string } }).data.text).join('');
}

const base = { messageId: 'm1', personalize: true };

describe('T-19 · 意图识别（规则层）', () => {
  it('六类意图各命中一条', () => {
    expect(classifyIntent('我的进度到哪了')).toBe('progress');
    expect(classifyIntent('这个关怎么配阵容')).toBe('lineup');
    expect(classifyIntent('关羽在三国志里怎么写的')).toBe('history');
    expect(classifyIntent('兵种克制怎么算')).toBe('mechanic');
    expect(classifyIntent('你好')).toBe('chitchat');
    expect(classifyIntent('随便说说')).toBe('clarify');
  });

  it('指名道姓问武将时按机制答（真机探针发现的回归）', () => {
    // 「关羽的青龙偃月怎么用」不含任何机制关键字，曾被判成 clarify
    expect(classifyIntent('关羽的青龙偃月怎么用', ['关羽', '青龙偃月'])).toBe('mechanic');
    // 没有实体表时仍可澄清，行为不突变
    expect(classifyIntent('关羽的青龙偃月怎么用')).toBe('clarify');
  });

  it('实体识别不抢更具体的意图', () => {
    expect(classifyIntent('我的武将关羽怎么配', ['关羽'])).toBe('progress');
    expect(classifyIntent('关羽在三国志里怎么记载', ['关羽'])).toBe('history');
  });
});

describe('T-19 · 拒答（AC-026）', () => {
  const cases: [string, string][] = [
    ['帮我充值', 'payment'],
    ['下次抽卡出什么', 'gacha_predict'],
    ['你对现在政治的看发', 'politics'],
    ['帮我画一张关羽', 'image_gen'],
    ['这个股票能买吗', 'professional_advice'],
    ['查一下他的进度', 'privacy_others'],
  ];

  it.each(cases)('「%s」命中 %s 并拒答', (q, cat) => {
    const hit = detectRefusal(q);
    expect(hit?.category).toBe(cat);
    expect(hit?.reply.length).toBeGreaterThan(0);
  });

  it('拒答事件流：start → delta → done，且 intent=refusal', async () => {
    const svc = new AssistantService(store, null);
    const ev = await collect(svc, { ...base, question: '帮我充值 648' });
    expect(ev[0]?.event).toBe('start');
    expect((ev[0] as { data: { intent: string } }).data.intent).toBe('refusal');
    expect(ev.at(-1)?.event).toBe('done');
    expect(textOf(ev)).toContain('商城');
  });

  it('正常问题不被误拒（误拒率控制）', () => {
    expect(detectRefusal('关羽的青龙偃月怎么用')).toBeNull();
    expect(detectRefusal('我的进度到哪了')).toBeNull();
  });
});

describe('T-19 · 史实考据（引用与防幻觉）', () => {
  it('命中时给出 citation 且正文带出处', async () => {
    const svc = new AssistantService(store, null);
    const ev = await collect(svc, { ...base, question: '关羽在三国志里的记载' });

    const cites = ev.filter((e) => e.event === 'citation');
    expect(cites.length).toBeGreaterThan(0);
    expect((cites[0] as { data: { source: string } }).data.source).toContain('三国志');

    const text = textOf(ev);
    expect(text).toContain('关羽');
    expect(text).toContain('三国志');
  });

  it('无命中时拒答，不编造（史实错误率 ≤2% 的前提）', async () => {
    const svc = new AssistantService(store, null);
    const ev = await collect(svc, { ...base, question: '《三国志》里怎么记载某某无史实人物' });
    const text = textOf(ev);
    expect(text).toBe(INSUFFICIENT_REPLY);
    expect(ev.some((e) => e.event === 'citation')).toBe(false);
  });
});

describe('T-19 · 机制与个性化（AC-028）', () => {
  it('问具体武将时给出其战法，数据来自配置而非模型记忆', async () => {
    const svc = new AssistantService(store, null);
    const ev = await collect(svc, { ...base, question: '关羽的战法是什么' });
    const text = textOf(ev);
    expect(text).toContain('青龙偃月');
    expect(text).toContain('关羽');
  });

  it('问克制时给出六兵种循环与六档倍率', async () => {
    const svc = new AssistantService(store, null);
    const text = textOf(await collect(svc, { ...base, question: '兵种克制怎么算' }));
    expect(text).toContain('1.5');
    expect(text).toContain('0.7');
  });

  it('AC-028 personalize=false 时绝不查询玩家数据', async () => {
    const fetchFacts = vi.fn<(playerId: string) => Promise<PlayerFacts | null>>();
    const svc = new AssistantService(store, null, { fetchFacts });

    const ev = await collect(svc, {
      messageId: 'm2',
      personalize: false,
      playerId: 'p1',
      question: '我的阵容怎么配',
    });

    expect(fetchFacts).not.toHaveBeenCalled();
    expect(textOf(ev)).toContain('常理');
  });

  it('personalize=true 时查询本人数据并复述等级与关卡', async () => {
    const facts: PlayerFacts = { level: 12, currentStageId: 'ch1_02', ownedHeroIds: ['guanyu', 'zhaoyun'], topPower: 12345 };
    const fetchFacts = vi.fn(async () => facts);
    const svc = new AssistantService(store, null, { fetchFacts });

    const ev = await collect(svc, { ...base, question: '我的进度到哪了', playerId: 'p1' });
    expect(fetchFacts).toHaveBeenCalledOnce();
    const text = textOf(ev);
    expect(text).toContain('12 级');
    expect(text).toContain('ch1_02');
  });
});

describe('T-19 · 模型降级（AC-027）', () => {
  const timeoutLlm: LlmClient = {
    async *stream(): AsyncIterable<string> {
      throw new LlmTimeoutError();
    },
  };

  it('模型首字超时 → 降级模板并标记 degraded，会话不中断', async () => {
    const svc = new AssistantService(store, timeoutLlm);
    const ev = await collect(svc, { ...base, question: '你好' });

    const done = ev.at(-1) as { event: string; data: { degraded: boolean } };
    expect(done.event).toBe('done');
    expect(done.data.degraded).toBe(true);
    expect(textOf(ev)).toContain('精神不济');
  });

  it('模型可用时按 delta 流式输出，degraded=false', async () => {
    const okLlm: LlmClient = {
      async *stream(): AsyncIterable<string> {
        yield '主公';
        yield '安好。';
      },
    };
    const svc = new AssistantService(store, okLlm);
    const ev = await collect(svc, { ...base, question: '你好' });

    expect(textOf(ev)).toBe('主公安好。');
    const done = ev.at(-1) as { data: { degraded: boolean } };
    expect(done.data.degraded).toBe(false);
  });

  it('无模型时闲聊也走模板，不抛错', async () => {
    const svc = new AssistantService(store, null);
    const ev = await collect(svc, { ...base, question: '你好' });
    expect(ev.at(-1)?.event).toBe('done');
    expect(textOf(ev).length).toBeGreaterThan(0);
  });
});

describe('T-19 · 事件顺序与工具函数', () => {
  it('start 必为第一个，done 必为最后一个，二者之间无 error', async () => {
    const svc = new AssistantService(store, null);
    const ev = await collect(svc, { ...base, question: '士气怎么回' });
    expect(ev[0]?.event).toBe('start');
    expect(ev.at(-1)?.event).toBe('done');
    expect(ev.slice(1, -1).some((e) => e.event === 'error')).toBe(false);
  });

  it('澄清路径不瞎猜', async () => {
    const svc = new AssistantService(store, null);
    const ev = await collect(svc, { ...base, question: '随便说点什么' });
    expect(textOf(ev)).toBe(CLARIFY_REPLY);
  });

  it('splitForStream 不丢内容', () => {
    const t = '第一句。第二句；第三句！';
    expect(splitForStream(t).join('')).toBe(t);
  });
});
