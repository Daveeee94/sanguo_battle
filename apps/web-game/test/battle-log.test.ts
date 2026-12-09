/**
 * 战报文案测试（T-36）
 *
 * 钉住一件容易反复犯的事：**界面上不能出现契约字段名**。
 * 上一版截图里战报显示的是 `敌 damage (80)`、`我 morale_change (1)`，
 * 这种泄漏不会让程序崩，但会让人以为程序坏了。
 */
import { describe, expect, it } from 'vitest';

import { formatEvent, recentEvents } from '../assets/scripts/battle/battle-log';
import type { BattleEvent } from '../assets/scripts/ports/types';

describe('T-36 · 战报文案', () => {
  it('伤害事件显示成中文，且带承受方前缀', () => {
    expect(formatEvent({ seq: 1, phase: 'damage', side: 'enemy', value: 80 })).toBe('敌·受到 80 伤害');
    expect(formatEvent({ seq: 2, phase: 'damage', side: 'ally', value: 12 })).toBe('我·受到 12 伤害');
  });

  it('士气变动带正负号', () => {
    expect(formatEvent({ seq: 1, phase: 'morale_change', side: 'ally', value: 1 })).toBe('我·士气 +1');
    expect(formatEvent({ seq: 2, phase: 'morale_change', side: 'ally', value: -2 })).toBe('我·士气 -2');
  });

  it('后端给了 text 就用 text（带人名的整句比查表更有信息量）', () => {
    expect(formatEvent({ seq: 1, phase: 'refill', side: 'ally', text: '马超顶上活跃位' })).toBe(
      '我·马超顶上活跃位',
    );
  });

  it('没有 side 的事件不加前缀（回合结束、开场这类全局事件）', () => {
    expect(formatEvent({ seq: 1, phase: 'battle_start' })).toBe('两军对圆');
    expect(formatEvent({ seq: 2, phase: 'round_end', value: 3 })).toBe('第 3 回合结束');
  });

  it('未登记的阶段原样兜底，不显示 undefined', () => {
    expect(formatEvent({ seq: 1, phase: 'unknown_phase' })).toBe('unknown_phase');
    for (const phase of ['damage', 'dot', 'heal', 'shield_absorb']) {
      const text = formatEvent({ seq: 1, phase, value: 1 });
      expect(text).not.toContain('undefined');
    }
  });

  it('recentEvents 只取尾部 N 条且保持原顺序', () => {
    const log: BattleEvent[] = Array.from({ length: 20 }, (_, i) => ({ seq: i + 1, phase: 'damage' }));
    const tail = recentEvents(log, 3);
    expect(tail.map((e) => e.seq)).toEqual([18, 19, 20]);
  });
});
