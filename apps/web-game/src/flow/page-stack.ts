/**
 * 页面栈（T-33）
 *
 * 为什么把页面栈抽成**不依赖引擎**的纯 TS：
 *   1. 它承载的是「哪些页面能返回、返回去哪」这类业务规则，不是渲染。
 *      混进 cc.Component 里就只能靠在编辑器里点了才知道对不对。
 *   2. 没有编辑器也能用单测把规则钉死——这跟 battle-core 零引擎是同一个理由（HR-02 的精神）。
 *   3. 客户端和服务端将来都可能需要「当前在哪个界面」这类状态（埋点、断线回到原页面）。
 *
 * 一个刻意的不对称：**战斗页不可返回**。
 * 战斗中按返回如果只是关掉界面，服务端那场战斗还活着，玩家会得到一场「僵尸战斗」——
 * 军令已经扣了，却再也进不去。所以返回键在战斗页必须交给战斗内逻辑（投降/认输）处理，
 * 而不是弹栈。
 */

export type PageId =
  | 'boot'
  | 'main_city'
  | 'map'
  | 'battle'
  | 'formation'
  | 'hero'
  | 'growth'
  | 'gacha'
  | 'codex'
  | 'arena'
  | 'assistant';

export interface PageRule {
  /** 能否被返回键关闭 */
  dismissible: boolean;
  /** 是否叠在下层之上（true 时下层仍然渲染，如弹窗式页面） */
  overlay: boolean;
  /** 打开时是否必须已有会话（cookie/sessionId） */
  requiresSession: boolean;
}

export const PAGE_RULES: Record<PageId, PageRule> = {
  boot: { dismissible: false, overlay: false, requiresSession: false },
  main_city: { dismissible: false, overlay: false, requiresSession: true },
  map: { dismissible: true, overlay: false, requiresSession: true },
  // 战斗不可返回：返回等于丢弃一场已扣军令的战斗
  battle: { dismissible: false, overlay: false, requiresSession: true },
  formation: { dismissible: true, overlay: true, requiresSession: true },
  hero: { dismissible: true, overlay: true, requiresSession: true },
  growth: { dismissible: true, overlay: true, requiresSession: true },
  gacha: { dismissible: true, overlay: true, requiresSession: true },
  codex: { dismissible: true, overlay: true, requiresSession: true },
  arena: { dismissible: true, overlay: false, requiresSession: true },
  assistant: { dismissible: true, overlay: true, requiresSession: true },
};

export type StackChange =
  | { kind: 'push'; to: PageId }
  | { kind: 'pop'; from: PageId; to: PageId }
  | { kind: 'replace'; from: PageId; to: PageId }
  | { kind: 'rejected'; action: 'push' | 'pop' | 'replace'; reason: string };

export type StackListener = (change: StackChange) => void;

/**
 * 栈式导航。
 *
 * 不用路由表而用栈：本作是「主城为根，各功能页可叠」的结构，
 * 栈天然表达「按了几次返回」，路由表要在每页手写 parent 指针，是同一件事的笨写法。
 */
export class PageStack {
  private readonly stack: PageId[];
  private readonly listeners: StackListener[] = [];

  constructor(root: PageId = 'boot') {
    this.stack = [root];
  }

  get current(): PageId {
    return this.stack[this.stack.length - 1]!;
  }

  /** 栈底页面（通常是 boot 或 main_city） */
  get root(): PageId {
    return this.stack[0]!;
  }

  get depth(): number {
    return this.stack.length;
  }

  /** 只读快照，供测试与埋点 */
  snapshot(): PageId[] {
    return [...this.stack];
  }

  on(listener: StackListener): () => void {
    this.listeners.push(listener);
    return () => {
      const i = this.listeners.indexOf(listener);
      if (i >= 0) this.listeners.splice(i, 1);
    };
  }

  /** 打开页面。已在该页时忽略，避免连点把同一个页面叠三层 */
  push(to: PageId): boolean {
    if (this.current === to) {
      this.emit({ kind: 'rejected', action: 'push', reason: 'already-current' });
      return false;
    }
    this.stack.push(to);
    this.emit({ kind: 'push', to });
    return true;
  }

  /**
   * 返回上一页。
   * @returns 是否真的弹栈；false 表示当前页不可返回（如战斗页）
   */
  pop(): boolean {
    const from = this.current;
    const rule = PAGE_RULES[from];

    if (!rule.dismissible) {
      this.emit({ kind: 'rejected', action: 'pop', reason: `${from}-not-dismissible` });
      return false;
    }
    if (this.stack.length <= 1) {
      // 栈底不可弹：否则玩家会退到一个不存在的界面（白屏）
      this.emit({ kind: 'rejected', action: 'pop', reason: 'at-root' });
      return false;
    }

    this.stack.pop();
    this.emit({ kind: 'pop', from, to: this.current });
    return true;
  }

  /** 替换栈顶（如 战斗结束 → 结算页 → 主城，用 replace 避免在栈里留一个死页面） */
  replace(to: PageId): boolean {
    const from = this.current;
    if (from === to) {
      this.emit({ kind: 'rejected', action: 'replace', reason: 'already-current' });
      return false;
    }
    this.stack[this.stack.length - 1] = to;
    this.emit({ kind: 'replace', from, to });
    return true;
  }

  /** 回到指定页面并清掉它上面的所有页面（战斗结束回主城用） */
  reset(to: PageId): boolean {
    const from = this.current;
    if (this.current === to && this.stack.length === 1) {
      this.emit({ kind: 'rejected', action: 'replace', reason: 'already-current' });
      return false;
    }
    this.stack.length = 0;
    this.stack.push(to);
    this.emit({ kind: 'replace', from, to });
    return true;
  }

  /** 当前页是否允许被返回键关闭（UI 用它决定要不要显示返回按钮） */
  canGoBack(): boolean {
    return PAGE_RULES[this.current].dismissible && this.stack.length > 1;
  }

  private emit(change: StackChange): void {
    for (const l of this.listeners) l(change);
  }
}
