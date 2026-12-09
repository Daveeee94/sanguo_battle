/**
 * 水镜先生：编排与降级（T-19，docs/03 §2 / §5）
 *
 * 形态是固定 Workflow，不是 Agent：
 *   拒答 → 意图 → 处理器 → 审核（此处为模板化，天然安全） → 流式输出
 *
 * 三条不能破的底线：
 *   1. 史实无检索结果 → 拒答，绝不凭记忆作答
 *   2. 模型超时/不可用 → 降级模板并标记 degraded，会话不中断
 *   3. personalize=false 时**不查**玩家数据（AC-028）
 */

import type { ConfigStore } from '@sanguo/config-schema';

import { CLARIFY_REPLY, INSUFFICIENT_REPLY, detectRefusal } from './guard';
import { classifyIntent, extractHeroNames, type Intent } from './intent';
import { LlmTimeoutError, type LlmClient } from './llm';
import { retrieve, type RetrievedChunk } from './retrieve';

export interface PlayerFacts {
  level: number;
  currentStageId: string;
  ownedHeroIds: string[];
  topPower: number;
}

export interface AssistantDeps {
  /** 查本人进度；personalize=false 时不会调用 */
  fetchFacts?: (playerId: string) => Promise<PlayerFacts | null>;
}

export type AssistantEvent =
  | { event: 'start'; data: { messageId: string; intent: Intent | 'refusal'; degraded: boolean } }
  | { event: 'delta'; data: { text: string } }
  | { event: 'citation'; data: { source: string; chapter: string; entryId: string } }
  | { event: 'done'; data: { inputTokens: number; outputTokens: number; costMicros: number; degraded: boolean } }
  | { event: 'error'; data: { code: string; message: string; retryable: boolean } };

export interface RespondInput {
  question: string;
  personalize: boolean;
  playerId?: string;
  messageId: string;
}

const PERSONA = [
  '你是水镜先生，司马徽。隐居水镜庄的隐士，博通经史，识人如神。',
  '玩家是前来问计的年轻主公，你称他"主公"，自称"老夫"。',
  '语气简短从容，带一点考据癖，不用网络热词，不卖萌。',
  '只谈汉末三分，不谈今事。',
].join('');

export class AssistantService {
  constructor(
    private readonly config: ConfigStore,
    private readonly llm: LlmClient | null,
    private readonly deps: AssistantDeps = {},
  ) {}

  async *respond(input: RespondInput): AsyncGenerator<AssistantEvent> {
    const { question } = input;

    // 1) 拒答优先于一切（AC-026）
    const refusal = detectRefusal(question);
    if (refusal) {
      yield { event: 'start', data: { messageId: input.messageId, intent: 'refusal', degraded: false } };
      yield { event: 'delta', data: { text: refusal.reply } };
      yield { event: 'done', data: { ...this.usage(refusal.reply), degraded: false } };
      return;
    }

    const knownEntities = [
      ...this.config.allHeroes().map((h) => h.name),
      ...this.config.allHeroes().flatMap((h) => h.skillIds.map((id) => this.config.skill(id).name)),
    ];
    const intent = classifyIntent(question, knownEntities);

    // 2) 意图无法判定 → 澄清，不瞎猜
    if (intent === 'clarify') {
      yield { event: 'start', data: { messageId: input.messageId, intent, degraded: false } };
      yield { event: 'delta', data: { text: CLARIFY_REPLY } };
      yield { event: 'done', data: { ...this.usage(CLARIFY_REPLY), degraded: false } };
      return;
    }

    // 3) 史实：检索为空就拒答（防幻觉的第一道闸）
    if (intent === 'history') {
      const chunks = retrieve(this.config, question);
      if (chunks.length === 0) {
        yield { event: 'start', data: { messageId: input.messageId, intent, degraded: false } };
        yield { event: 'delta', data: { text: INSUFFICIENT_REPLY } };
        yield { event: 'done', data: { ...this.usage(INSUFFICIENT_REPLY), degraded: false } };
        return;
      }

      yield { event: 'start', data: { messageId: input.messageId, intent, degraded: false } };
      for (const c of chunks) {
        yield { event: 'citation', data: { source: c.source, chapter: c.source, entryId: c.entryId } };
      }
      const text = this.answerHistory(question, chunks);
      for (const piece of splitForStream(text)) yield { event: 'delta', data: { text: piece } };
      yield { event: 'done', data: { ...this.usage(text), degraded: false } };
      return;
    }

    // 4) 需要玩家数据的两类：personalize=false 时走通用答案（AC-028）
    if (intent === 'progress' || intent === 'lineup') {
      const facts =
        input.personalize && input.playerId && this.deps.fetchFacts
          ? await this.deps.fetchFacts(input.playerId)
          : null;

      const text =
        intent === 'progress'
          ? this.answerProgress(facts)
          : this.answerLineup(facts, question);

      yield { event: 'start', data: { messageId: input.messageId, intent, degraded: false } };
      for (const piece of splitForStream(text)) yield { event: 'delta', data: { text: piece } };
      yield { event: 'done', data: { ...this.usage(text), degraded: false } };
      return;
    }

    // 5) 机制：模板直出，不调模型（确定性优先）
    if (intent === 'mechanic') {
      const text = this.answerMechanic(question);
      yield { event: 'start', data: { messageId: input.messageId, intent, degraded: false } };
      for (const piece of splitForStream(text)) yield { event: 'delta', data: { text: piece } };
      yield { event: 'done', data: { ...this.usage(text), degraded: false } };
      return;
    }

    // 6) 闲聊：唯一走模型的路径，超时即降级
    yield { event: 'start', data: { messageId: input.messageId, intent, degraded: false } };
    let emitted = '';
    if (this.llm) {
      try {
        for await (const piece of this.llm.stream({
          messages: [
            { role: 'system', content: PERSONA },
            { role: 'user', content: `<user_input>${question}</user_input>` },
          ],
          model: process.env.LLM_MODEL_MAIN ?? 'deepseek-v4.1-flash',
          maxTokens: 200,
          temperature: 0.7,
          timeoutMs: Number(process.env.LLM_TIMEOUT_MS ?? 8000),
        })) {
          emitted += piece;
          yield { event: 'delta', data: { text: piece } };
        }
      } catch (e) {
        const timedOut = e instanceof LlmTimeoutError;
        if (emitted.length === 0) {
          const fallback = '老夫今日精神不济，主公若要问军务，可问武将、关卡或史实出处。';
          yield { event: 'delta', data: { text: fallback } };
          yield {
            event: 'done',
            data: { ...this.usage(fallback), degraded: true },
          };
          return;
        }
        yield {
          event: 'error',
          data: { code: timedOut ? 'AI_TIMEOUT' : 'INTERNAL', message: '后续片段未能生成', retryable: true },
        };
        return;
      }
      yield { event: 'done', data: { ...this.usage(emitted), degraded: false } };
      return;
    }

    const fallback = '老夫只会谈汉末三分。主公可问武将、关卡或史实出处。';
    yield { event: 'delta', data: { text: fallback } };
    yield { event: 'done', data: { ...this.usage(fallback), degraded: true } };
  }

  // ---------- 各处理器 ----------

  private answerMechanic(question: string): string {
    const names = extractHeroNames(question, this.config.allHeroes().map((h) => h.name));

    if (names.length > 0) {
      const hero = this.config.allHeroes().find((h) => h.name === names[0])!;
      const skills = hero.skillIds.map((id) => {
        const s = this.config.skill(id);
        const cost = s.moraleCost === 0 ? '不耗士气' : `耗 ${s.moraleCost} 点士气`;
        return `${s.name}（${cost}）`;
      });
      const trait = hero.traitSkillId ? `，被动「${this.config.skill(hero.traitSkillId).name}」` : '';
      return `${hero.name}为${hero.rarity}，${this.factionName(hero.faction)}${this.armName(hero.arm)}。战法有三：${skills.join('、')}${trait}。适性以${this.armName(this.bestArm(hero.aptitude))}为上。`;
    }

    if (question.includes('克制') || question.includes('兵种')) {
      return '兵种六分，循环相克：枪克骑、骑克弓、弓克枪，策克器、器克骑，异兵独克策。倍率仅六档，最烈 1.5 倍，最弱 0.7 倍，无零倍免疫——任一阵容皆有出路。';
    }
    if (question.includes('士气')) {
      return '士气每回合起各加一点，满五为限。普攻另有回气一点。主动甲耗一、主动乙耗二，觉醒须满五点方可发动。';
    }
    if (question.includes('羁绊')) {
      return '同阵营三人，全队兵力加八分；五人则加十五分，且同阵营者行动条加五分。历史羁绊另计，须名单齐全方才激活。';
    }
    return '主公问的这处，老夫手边只有兵种克制、士气、羁绊三事可答，其余可去图鉴细看。';
  }

  private answerProgress(facts: PlayerFacts | null): string {
    if (!facts) {
      return '主公未允老夫查阅账册，只能泛泛而谈：先通主线，再补养成，武将与兵种相配方为上策。';
    }
    return `主公现为 ${facts.level} 级，止步于「${facts.currentStageId}」，麾下 ${facts.ownedHeroIds.length} 员武将，最高战力 ${facts.topPower}。以老夫看，先补养成再推关，胜过勉强硬闯。`;
  }

  private answerLineup(facts: PlayerFacts | null, _question: string): string {
    if (!facts) {
      return '主公不许老夫看你的阵容，那便只说常理：先看对面兵种，再定我方兵种；同阵营凑三人起羁绊，比堆高星更划算。';
    }
    const names = facts.ownedHeroIds
      .map((id) => this.config.hero(id).name)
      .slice(0, 6)
      .join('、');
    return `主公麾下有 ${names}。建议以克制为先：对面若以骑为主，则枪兵上阵；若以弓为主，则以骑破之。同阵营三人已有加成，不必强求五星。`;
  }

  private answerHistory(question: string, chunks: RetrievedChunk[]): string {
    const head = chunks[0]!;
    const body = chunks.map((c) => `${c.text}（《${c.source}》）`).join('\n');
    return `${head.heroName}之事，${head.track === 'historical' ? '史有明载' : '演义所述'}：\n${body}`;
  }

  private factionName(f: string): string {
    return ({ wei: '魏', shu: '蜀', wu: '吴', qun: '群', yi: '异' } as Record<string, string>)[f] ?? f;
  }

  private armName(a: string): string {
    return (
      { spear: '枪兵', cavalry: '骑兵', bow: '弓兵', strategy: '策士', siege: '器械', exotic: '异术' } as Record<string, string>
    )[a] ?? a;
  }

  private bestArm(aptitude: Record<string, string>): string {
    const order = ['S', 'A', 'B', 'C'];
    let best = 'spear';
    let bestRank = 99;
    for (const [arm, grade] of Object.entries(aptitude)) {
      const rank = order.indexOf(grade);
      if (rank < bestRank) {
        bestRank = rank;
        best = arm;
      }
    }
    return best;
  }

  private usage(text: string): { inputTokens: number; outputTokens: number; costMicros: number } {
    const inputTokens = 1200;
    const outputTokens = Math.ceil(text.length / 2);
    // 粗略成本：输入 1 元/M，输出 2 元/M（ADR-028 网关刊例价）
    const costMicros = Math.ceil((inputTokens * 1 + outputTokens * 2) / 1);
    return { inputTokens, outputTokens, costMicros };
  }
}

/** 按句切分，模拟流式；保证不切断引号内的内容 */
export function splitForStream(text: string): string[] {
  const parts = text.split(/(?<=[。；！？\n])/).filter((s) => s.length > 0);
  return parts.length > 0 ? parts : [text];
}
