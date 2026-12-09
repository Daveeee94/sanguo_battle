/**
 * 启动器（T-33 / T-34）——挂在这个场景的 Canvas 节点上
 *
 * 它是 Cocos 世界与引擎无关层之间**唯一**的焊点：
 *   FlowController（页面栈 + 输入） ← 不 import 'cc'
 *   ports（HTTP / 会话）             ← 只 import 鸭子类型，能单测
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
import { ApiError } from '../ports/api-error';
import { createPorts, type Ports } from '../ports/index';
import { buildBootScreen, buildCodexScreen, buildMainCityScreen, type BootStatus, type ScreenHandlers } from '../view/screens';
import { PALETTE, uiLabel, uiNode } from '../view/ui-kit';

const { ccclass } = _decorator;

@ccclass('Bootstrap')
export class Bootstrap extends Component {
  private flow: FlowController | null = null;
  private adapter: InputAdapter | null = null;
  private ports: Ports | null = null;
  private content: Node | null = null;
  private unsubscribe: (() => void) | null = null;

  private boot: BootStatus = { phase: 'connecting', label: '正在连接服务端…' };
  /** 主城摘要缓存：切页面不该触发第二次 bootstrap 请求 */
  private cityDetail: string | null = null;

  start(): void {
    this.flow = new FlowController('boot');
    this.adapter = new InputAdapter(this.flow.input);
    this.adapter.attach();
    this.ports = createPorts();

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
    void this.connect();
  }

  onDestroy(): void {
    this.unsubscribe?.();
    this.adapter?.detach();
    this.flow?.dispose();
    this.flow = null;
    this.adapter = null;
    this.ports = null;
  }

  /**
   * 连接流程：游客会话 → 主城摘要。
   *
   * 两步都成功才算 ready。只做第一步的话，Boot 会显示「已连接」但进主城后立刻失败，
   * 那个失败发生在另一个页面，排查时很难联想到是启动阶段的问题。
   */
  private async connect(): Promise<void> {
    const ports = this.ports;
    if (!ports) return;

    this.boot = { phase: 'connecting', label: '正在连接服务端…' };
    this.render();

    try {
      const session = await ports.session.ensure();
      const boot = await ports.api.bootstrap();
      this.cityDetail = `玩家 ${boot.player.nickname} Lv.${boot.player.level} · ${boot.contentVersion}`;
      this.boot = {
        phase: 'ready',
        label: '已连接',
        detail: this.cityDetail,
      };
      // traceId 一定进日志：验收要的就是这一行
      console.info(`[boot] 会话就绪 trace=${session.traceId} player=${session.playerId}`);
    } catch (e) {
      const error = e instanceof ApiError ? e : null;
      this.boot = {
        phase: 'error',
        label: `连接失败：${error?.code ?? '未知错误'}`,
        // 不显示 message 原文（docs/05 §4），只显示 code + traceId
        detail: error ? `trace ${error.traceId}` : String(e),
      };
      console.error(`[boot] 连接失败 ${error?.toString() ?? String(e)}`);
    }

    this.render();
  }

  private handlers(): ScreenHandlers {
    const flow = this.flow!;
    return {
      onEnterCity: () => {
        // 未连接时不给跳：进了主城也是空壳，只会让人以为「数据加载不出来」
        if (this.boot.phase !== 'ready') return;
        flow.toRoot('main_city');
      },
      onOpenCodex: () => flow.goto('codex'),
      onBackToCity: () => flow.back(),
      onRetryConnect: () => void this.connect(),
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
        buildBootScreen(content, handlers, this.boot);
        break;
      case 'main_city':
        buildMainCityScreen(content, handlers, {
          phase: this.boot.phase,
          label: this.boot.label,
          ...(this.cityDetail ? { detail: this.cityDetail } : {}),
        });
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
    const label = uiLabel(`${page} 界面尚未实现（T-35 / T-36 补）`, {
      fontSize: 26,
      color: PALETTE.dim,
      width: 760,
    });
    placeholder.addChild(label);
    content.addChild(placeholder);
  }
}
