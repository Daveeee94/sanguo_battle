/**
 * 意图识别（T-19，docs/03 §2）
 *
 * 顺序：关键字规则 → 实体识别（武将/技能名）→ 无法判定则澄清。
 * 这里刻意**不调模型**：六类意图边界清晰，规则命中率足够，
 * 而调模型的代价是延迟与不确定（确定性优先于智能）。
 *
 * 实体识别这一层是补的：真机探针发现「关羽的青龙偃月怎么用」不含任何
 * 机制关键字，被判成 clarify。用户明明指名道姓问了，却得到「请说细些」。
 */

export type Intent =
  | 'mechanic'
  | 'progress'
  | 'lineup'
  | 'history'
  | 'chitchat'
  | 'clarify';

interface IntentRule {
  intent: Exclude<Intent, 'clarify'>;
  keywords: string[];
}

const RULES: IntentRule[] = [
  {
    intent: 'progress',
    keywords: ['我的进度', '我打到', '我还差', '我有什么', '我的武将', '我拥有', '我的等级', '我卡在'],
  },
  {
    intent: 'lineup',
    keywords: ['怎么配', '阵容', '编队', '搭配', '推荐谁', '上谁', '带谁', '怎么打'],
  },
  {
    intent: 'history',
    keywords: ['史实', '三国志', '演义', '出处', '原型', '历史上', '记载', '本名'],
  },
  {
    intent: 'mechanic',
    keywords: ['克制', '兵种', '士气', '技能', '战法', '羁绊', '突破', '觉醒', '属性', '伤害', '规则', '怎么算'],
  },
  {
    intent: 'chitchat',
    keywords: ['你好', '在吗', '你是谁', '聊聊', '天气', '喜欢', '谢谢'],
  },
];

/**
 * @param knownEntities 武将名、技能名等已知实体；命中即视为机制问答
 */
export function classifyIntent(question: string, knownEntities: string[] = []): Intent {
  const q = question.toLowerCase();
  // 命中越具体越靠前：progress/lineup 优先于 mechanic
  for (const rule of RULES) {
    if (rule.keywords.some((k) => q.includes(k.toLowerCase()))) {
      return rule.intent;
    }
  }

  // 指名道姓问某个武将/技能，按机制答（比回一句「请说细些」有用）
  if (knownEntities.some((e) => e.length >= 2 && question.includes(e))) {
    return 'mechanic';
  }

  return 'clarify';
}

/** 从问题里抽出被提到的武将名（用于检索与技能查询） */
export function extractHeroNames(question: string, names: string[]): string[] {
  return names.filter((n) => question.includes(n));
}
