/**
 * 流程控制（T-33）
 *
 * 把「页面栈」和「输入」焊在一起：这一层回答的问题是
 * 「玩家按下返回，当前应该发生什么」——这是 Boot → 主城 → 功能页 这条链的骨架。
 *
 * 引擎无关。Cocos 侧只需要在 `input-adapter.ts` 里把键盘 ESC / Android 返回键
 * 转成 `dispatch('back')`，以及监听 `onChange` 去切场景。
 */

import { InputManager, type InputAction } from '../input/input-manager';
import { PAGE_RULES, PageStack, type PageId, type StackChange } from './page-stack';

export class FlowController {
  readonly pages: PageStack;
  readonly input: InputManager;

  constructor(root: PageId = 'boot') {
    this.pages = new PageStack(root);
    this.input = new InputManager();

    // 兜底处理器，优先级最低：任何页面都没接手「返回」时，才由它弹栈。
    // 弹不动（战斗页 / 栈底）就返回 false，让这次输入彻底作废——
    // 绝不能让「返回」穿透到更下层去做别的事，玩家会莫名其妙被弹出主城。
    this.input.register({
      id: 'flow:back',
      priority: 0,
      handle: (action: InputAction) => {
        if (action !== 'back') return false;
        return this.pages.pop();
      },
    });
  }

  get current(): PageId {
    return this.pages.current;
  }

  goto(page: PageId): boolean {
    return this.pages.push(page);
  }

  back(): boolean {
    return this.pages.pop();
  }

  /** 战斗结束回主城：清栈，避免返回键回到一场已经结束的战斗 */
  toRoot(page: PageId = 'main_city'): boolean {
    return this.pages.reset(page);
  }

  /** 订阅页面变化，UI 层据此加载/卸载场景 */
  onChange(listener: (change: StackChange) => void): () => void {
    return this.pages.on(listener);
  }

  /** 当前页面是否需要会话（Boot 之后才需要） */
  needsSession(): boolean {
    return PAGE_RULES[this.current].requiresSession;
  }

  dispose(): void {
    this.input.clear();
  }
}
