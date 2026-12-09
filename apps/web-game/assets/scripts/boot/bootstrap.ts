/**
 * 启动器（T-33）——挂在这个场景的 Canvas 节点上
 *
 * 它是 Cocos 世界与引擎无关层之间**唯一**的焊点：
 *   FlowController（页面栈 + 输入） ← 不 import 'cc'
 *   InputAdapter / screens          ← 只在这里被接起来
 *
 * 渲染策略是「整页重建」而不是「页面缓存后显隐」：
 * Demo 的页面没有滚动位置、没有输入框草稿，重建的代价只有几十个节点；
 * 而缓存一套页面显隐逻辑，换来的是「返回后弹窗还开着」这类 bug。
 * 等页面有了必须保留的瞬时状态（聊天输入中、战斗中），再改成显隐。
 */
import { _decorator, Component, Node, UITransform } from 'cc';

import { FlowController } from '../flow/flow-controller';
import type { PageId } from '../flow/page-stack';
import { InputAdapter } from '../input/input-adapter';
import { buildBootScreen, buildCodexScreen, buildMainCityScreen, type ScreenHandlers } from '../view/screens';
import { PALETTE, uiLabel, uiNode } from '../view/ui-kit';

const { ccclass } = _decorator;

@ccclass('Bootstrap')
export class Bootstrap extends Component {
  private flow: FlowController | null = null;
  private adapter: InputAdapter | null = null;
  private content: Node | null = null;
  private unsubscribe: (() => void) | null = null;

  start(): void {
    this.flow = new FlowController('boot');
    this.adapter = new InputAdapter(this.flow.input);
    this.adapter.attach();

    // 所有页面都挂在这个容器下：切页时只毁它，不会误伤 Canvas 自带的 Camera
    this.content = uiNode('Content');
    const canvasTransform = this.node.getComponent(UITransform);
    if (canvasTransform) {
      this.content.getComponent(UITransform)?.setContentSize(canvasTransform.width, canvasTransform.height);
    }
    this.node.addChild(this.content);

    this.unsubscribe = this.flow.onChange((change) => {
      // rejected 表示这次操作被规则挡住（比如在主城按 ESC），界面没有任何变化，
      // 不重建。重建会闪一下，玩家会以为「点了但没反应」是卡了。
      if (change.kind === 'rejected') {
        console.log(`[flow] ${change.action} 被拒：${change.reason}`);
        return;
      }
      this.render();
    });

    this.render();
  }

  onDestroy(): void {
    this.unsubscribe?.();
    this.adapter?.detach();
    this.flow?.dispose();
    this.flow = null;
    this.adapter = null;
  }

  private handlers(): ScreenHandlers {
    const flow = this.flow!;
    return {
      onEnterCity: () => flow.toRoot('main_city'),
      onOpenCodex: () => flow.goto('codex'),
      onBackToCity: () => flow.back(),
    };
  }

  private render(): void {
    const flow = this.flow;
    const content = this.content;
    if (!flow || !content) return;

    content.destroyAllChildren();

    const handlers = this.handlers();
    const page = flow.current;
    switch (page) {
      case 'boot':
        buildBootScreen(content, handlers);
        break;
      case 'main_city':
        buildMainCityScreen(content, handlers);
        break;
      case 'codex':
        buildCodexScreen(content, handlers);
        break;
      default:
        this.renderPlaceholder(content, page);
        break;
    }

    console.log(`[flow] 当前页面：${page}，栈深 ${flow.pages.depth}`);
  }

  /** 还没做的页面：明确画出来，而不是给一块白屏让人猜 */
  private renderPlaceholder(content: Node, page: PageId): void {
    const placeholder = uiNode(`Page:${page}`, 800, 120);
    const label = uiLabel(`${page} 界面尚未实现（T-34 之后逐个补）`, {
      fontSize: 26,
      color: PALETTE.dim,
      width: 760,
    });
    placeholder.addChild(label);
    content.addChild(placeholder);
  }
}
