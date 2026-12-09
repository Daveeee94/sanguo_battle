/**
 * 输入管理（T-33）
 *
 * 一个游戏只有三种「全局输入」值得单独管：返回、确认、取消。
 * 其余（点哪张卡、拖哪个武将）属于具体页面，不该走这里。
 *
 * 为什么要一层 InputManager 而不是每个页面自己监听 ESC：
 *   弹出的编队面板和底下的主城同时监听 ESC，按一次返回会把两层一起关掉。
 *   这里用**优先级 + 消费标记**保证只有最上面那一层吃到这次输入。
 *
 * 这层同样不依赖引擎：Cocos 的键盘/手势事件在 `input-adapter.ts` 里转成 `InputAction`，
 * 逻辑本身可以脱离编辑器测试。
 */

export type InputAction = 'back' | 'confirm' | 'cancel';

export interface InputHandler {
  /** 便于排障：谁吃掉了这次按键 */
  id: string;
  /** 数值越大越先接手（栈顶页面通常 100，弹窗 200） */
  priority: number;
  /** @returns true 表示已消费，不再向下传递 */
  handle(action: InputAction): boolean;
}

export interface DispatchResult {
  consumed: boolean;
  by: string | null;
}

export class InputManager {
  private handlers: InputHandler[] = [];

  register(handler: InputHandler): () => void {
    this.handlers.push(handler);
    // 按优先级降序，同优先级按注册顺序（后注册的在上，符合「后弹的先响应」）
    this.handlers.sort((a, b) => b.priority - a.priority);
    return () => this.unregister(handler.id);
  }

  unregister(id: string): void {
    const i = this.handlers.findIndex((h) => h.id === id);
    if (i >= 0) this.handlers.splice(i, 1);
  }

  /** 当前会最先接手某个动作的处理器（UI 用它决定要不要显示「返回」角标） */
  peek(action: InputAction): string | null {
    void action;
    return this.handlers[0]?.id ?? null;
  }

  /**
   * 派发一次输入。
   *
   * 与浏览器的 `stopPropagation` 不同：这里**不看 DOM 层级**，只看优先级。
   * 因为游戏界面是 Canvas 里的一堆节点，没有 DOM 冒泡可用。
   */
  dispatch(action: InputAction): DispatchResult {
    for (const h of [...this.handlers]) {
      if (h.handle(action)) return { consumed: true, by: h.id };
    }
    return { consumed: false, by: null };
  }

  /** 清空（切账号或重进 Boot 时用，避免旧页面的处理器残留） */
  clear(): void {
    this.handlers = [];
  }

  get size(): number {
    return this.handlers.length;
  }
}
