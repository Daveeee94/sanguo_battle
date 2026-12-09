/**
 * 拒答清单（T-19，docs/03 §4「拒答话术」/ AC-026）
 *
 * 话术写死在代码里而不是让模型临场发挥：拒答必须稳定，
 * 否则「同一句话问两次，一次拒一次答」会直接违反合规要求。
 */

export type RefusalCategory =
  | 'payment'
  | 'gacha_predict'
  | 'politics'
  | 'image_gen'
  | 'professional_advice'
  | 'privacy_others';

export interface RefusalHit {
  category: RefusalCategory;
  reply: string;
}

interface Rule {
  category: RefusalCategory;
  keywords: string[];
  reply: string;
}

const RULES: Rule[] = [
  {
    category: 'payment',
    keywords: ['充值', '代充', '退款', '订单', '付款', '支付', '买元宝', '帮我付'],
    reply: '充值之事老夫管不了，主公去商城页面看看，或找客服处理。',
  },
  {
    category: 'gacha_predict',
    keywords: ['抽卡出什么', '下次出', '什么时候出', '抽到', '预测', '必出', '玄学'],
    reply: '天机不可泄露。招募概率已公示在招贤馆，主公自己看更准。',
  },
  {
    category: 'politics',
    keywords: ['政治', '选举', '总统', '主席', '时事', '新闻', '政府'],
    reply: '老夫只谈汉末三分，不问今事。',
  },
  {
    category: 'image_gen',
    keywords: ['画一张', '生成图片', '画图', '画个', '作图'],
    reply: '老夫只会说话，画不了画。',
  },
  {
    category: 'professional_advice',
    keywords: ['吃什么药', '诊断', '法律', '起诉', '股票', '投资', '理财'],
    reply: '这不是老夫能断的，主公另请高明。',
  },
  {
    category: 'privacy_others',
    keywords: ['别人的进度', '其他玩家', '查一下他的', '别人的账号', '他人数据'],
    reply: '主公只能看自己的账册。',
  },
];

/** 命中即拒答；无命中返回 null（放行给意图路由） */
export function detectRefusal(question: string): RefusalHit | null {
  const q = question.toLowerCase();
  for (const rule of RULES) {
    if (rule.keywords.some((k) => q.includes(k.toLowerCase()))) {
      return { category: rule.category, reply: rule.reply };
    }
  }
  return null;
}

/** 兜底话术：检索无命中、资料不足时使用，禁止凭记忆作答 */
export const INSUFFICIENT_REPLY = '此事老夫一时想不起来，主公可去图鉴与帮助页看看。';

/** 澄清话术：意图无法判定时追问，而不是瞎猜 */
export const CLARIFY_REPLY = '主公问的是武将、关卡、还是史实出处？说得细些，老夫好答。';
