/**
 * 战报文案（T-36）
 *
 * 为什么单独一个文件、且不 import 'cc'：这是**文案映射**，不是绘制。
 *   1. 它能被单测覆盖——而「把契约字段名印到界面上」这种问题只有截图能发现，
 *      有了这层映射就能用断言钉住。
 *   2. 将来要做多语言、或者要把战报写进回放解说，改的是一个纯函数。
 */
import type { BattleEvent } from '../ports/types';

/**
 * 事件阶段 → 中文。
 *
 * 之前直接把 `phase` 印在界面上，玩家看到 `敌 damage (80)`、`我 morale_change (1)`——
 * 那是契约字段名，不是话。截图里一眼就能看出「这不是给玩家看的东西」。
 */
const PHASE_TEXT: Record<string, (value?: number) => string> = {
  battle_start: () => '两军对圆',
  round_end: (v) => `第 ${v ?? '?'} 回合结束`,
  attack: () => '挥军而击',
  skill_use: () => '施展技能',
  damage: (v) => `受到 ${v ?? 0} 伤害`,
  crit: () => '暴击！',
  heal: (v) => `回复 ${v ?? 0} 兵力`,
  shield_absorb: (v) => `护盾吸收 ${v ?? 0}`,
  defend: () => '摆出防御姿态',
  swap: () => '换将',
  refill: () => '顶上活跃位',
  death: () => '部曲溃散',
  status_apply: () => '中了状态',
  status_expire: () => '状态结束',
  dot: (v) => `持续伤害 ${v ?? 0}`,
  stun_skip: () => '被震慑，无法行动',
  morale_change: (v) => `士气 ${(v ?? 0) > 0 ? '+' : ''}${v ?? 0}`,
  battle_end: () => '战斗结束',
};

/**
 * 一行战报。
 *
 * 优先级：`text`（后端给的带人名整句，如「马超顶上活跃位」）> 阶段查表 > 原样兜底。
 * `side` 是**承受方**（伤害事件里指被打的那个），所以「我·受到 80 伤害」读得通。
 */
export function formatEvent(event: BattleEvent): string {
  const who = event.side === 'ally' ? '我' : event.side === 'enemy' ? '敌' : '';
  const body = event.text ?? PHASE_TEXT[event.phase]?.(event.value) ?? event.phase;
  return who ? `${who}·${body}` : body;
}

/** 战报里最多显示最近 N 条（面板高度决定的，不是业务规则） */
export const LOG_VISIBLE_LINES = 11;

/** 取要显示的尾部若干条 */
export function recentEvents(log: BattleEvent[], limit = LOG_VISIBLE_LINES): BattleEvent[] {
  return log.slice(-limit);
}
