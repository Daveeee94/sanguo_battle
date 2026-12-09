/**
 * T-33 测试：页面栈与输入管理
 *
 * 这些规则都不是「看起来对」就行，而是会在真实对局里咬人的：
 *   战斗中按返回 → 服务端那场战斗还活着，军令已扣却进不去（僵尸战斗）
 *   弹窗与底页同时监听 ESC → 一次返回关掉两层
 */

import { describe, expect, it } from 'vitest';

// 测试放在 assets/ 之外：Creator 会把 assets 下所有 .ts 编进游戏包，
// 而 .test.ts 依赖 vitest，混进去会直接炸掉 Web 构建。
import { FlowController } from '../assets/scripts/flow/flow-controller';
import { PAGE_RULES, PageStack } from '../assets/scripts/flow/page-stack';
import { InputManager } from '../assets/scripts/input/input-manager';

describe('T-33 · 页面栈', () => {
  it('Boot 起步，push 到主城', () => {
    const s = new PageStack('boot');
    expect(s.current).toBe('boot');
    expect(s.depth).toBe(1);

    expect(s.push('main_city')).toBe(true);
    expect(s.current).toBe('main_city');
    expect(s.depth).toBe(2);
    expect(s.snapshot()).toEqual(['boot', 'main_city']);
  });

  it('重复打开同一页被忽略（连点不该叠三层）', () => {
    const s = new PageStack('main_city');
    expect(s.push('hero')).toBe(true);
    expect(s.push('hero')).toBe(false);
    expect(s.depth).toBe(2);
  });

  it('战斗页不可返回：否则军令已扣的战斗会变成进不去的僵尸', () => {
    const s = new PageStack('main_city');
    s.push('map');
    s.push('battle');

    expect(PAGE_RULES.battle.dismissible).toBe(false);
    expect(s.pop()).toBe(false);
    expect(s.current).toBe('battle');
  });

  it('栈底不可弹，避免退到不存在的白屏', () => {
    const s = new PageStack('main_city');
    expect(s.pop()).toBe(false);
  });

  it('reset 清掉中间页面：战斗结束回主城不该留一层死页面', () => {
    const s = new PageStack('boot');
    s.push('main_city');
    s.push('map');
    s.push('battle');

    expect(s.reset('main_city')).toBe(true);
    expect(s.snapshot()).toEqual(['main_city']);
    expect(s.current).toBe('main_city');
  });

  it('replace 替换栈顶（结算页 → 主城）', () => {
    const s = new PageStack('main_city');
    s.push('battle');
    expect(s.replace('main_city')).toBe(true);
    expect(s.snapshot()).toEqual(['main_city', 'main_city']);
  });

  it('canGoBack 与页面规则一致', () => {
    const s = new PageStack('main_city');
    expect(s.canGoBack()).toBe(false); // 栈底
    s.push('hero');
    expect(s.canGoBack()).toBe(true); // 弹窗页可返回
    s.push('battle');
    expect(s.canGoBack()).toBe(false); // 战斗页不可返回
  });

  it('变更事件带 from/to，UI 才知道卸哪个装哪个', () => {
    const s = new PageStack('main_city');
    const seen: string[] = [];
    s.on((c) => seen.push(c.kind === 'rejected' ? `rejected:${c.reason}` : `${c.kind}:${c.to}`));

    s.push('hero');
    s.pop();
    s.push('hero');
    s.push('hero');

    expect(seen).toEqual(['push:hero', 'pop:main_city', 'push:hero', 'rejected:already-current']);
  });
});

describe('T-33 · 输入管理', () => {
  it('高优先级先接手，消费后不再向下传', () => {
    const m = new InputManager();
    const order: string[] = [];

    m.register({ id: 'page', priority: 100, handle: (a) => { order.push(`page:${a}`); return false; } });
    m.register({ id: 'modal', priority: 200, handle: (a) => { order.push(`modal:${a}`); return a === 'back'; } });

    const r = m.dispatch('back');
    expect(r).toEqual({ consumed: true, by: 'modal' });
    expect(order).toEqual(['modal:back']); // page 没被调用
  });

  it('没人消费时返回未消费，而不是静默吞掉', () => {
    const m = new InputManager();
    m.register({ id: 'a', priority: 1, handle: () => false });
    expect(m.dispatch('confirm')).toEqual({ consumed: false, by: null });
  });

  it('注销后不再收到输入', () => {
    const m = new InputManager();
    const off = m.register({ id: 'tmp', priority: 10, handle: () => true });
    expect(m.size).toBe(1);
    off();
    expect(m.size).toBe(0);
    expect(m.dispatch('back').consumed).toBe(false);
  });
});

describe('T-33 · 流程控制', () => {
  it('Boot → 主城 → 武将页，返回键逐层退回', () => {
    const f = new FlowController('boot');
    f.goto('main_city');
    f.goto('hero');

    expect(f.current).toBe('hero');
    expect(f.input.dispatch('back').consumed).toBe(true);
    expect(f.current).toBe('main_city');
    expect(f.input.dispatch('back').consumed).toBe(false); // 主城是根，退不动
    expect(f.current).toBe('main_city');
  });

  it('战斗页吞掉返回键：不弹栈，也不让下层接手', () => {
    const f = new FlowController('main_city');
    f.goto('map');
    f.goto('battle');

    const r = f.input.dispatch('back');
    expect(r.consumed).toBe(false);
    expect(f.current).toBe('battle');
  });

  it('页面自己的处理器可以抢在流程之前消费返回（如编队面板）', () => {
    const f = new FlowController('main_city');
    f.goto('formation');

    let closed = false;
    f.input.register({
      id: 'formation:panel',
      priority: 300,
      handle: (a) => {
        if (a !== 'back') return false;
        closed = true;
        return true;
      },
    });

    expect(f.input.dispatch('back').consumed).toBe(true);
    expect(closed).toBe(true);
    expect(f.current).toBe('formation'); // 流程层没弹栈
  });

  it('toRoot 清栈，返回键不会再回到已结束的战斗', () => {
    const f = new FlowController('main_city');
    f.goto('map');
    f.goto('battle');
    f.toRoot('main_city');

    expect(f.pages.snapshot()).toEqual(['main_city']);
    expect(f.input.dispatch('back').consumed).toBe(false);
  });

  it('会话需求与页面规则一致：Boot 不要会话，主城要', () => {
    const f = new FlowController('boot');
    expect(f.needsSession()).toBe(false);
    f.goto('main_city');
    expect(f.needsSession()).toBe(true);
  });
});
