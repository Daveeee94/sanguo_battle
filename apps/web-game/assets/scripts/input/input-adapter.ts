/**
 * 输入适配器（T-33）
 *
 * 这是**唯一**允许 import 'cc' 的输入文件。职责只有一个：
 * 把 Cocos 的键盘 / 原生返回键事件，翻译成引擎无关层认识的 `InputAction`。
 *
 * 为什么要把这条界线划得这么死：
 *   `input-manager.ts` 里的「优先级 + 消费标记」是业务规则（弹窗和底页不能同时吃 ESC），
 *   这条规则必须在没有编辑器的地方也能测。一旦它 import 了 'cc'，单测就得拉起整个引擎。
 */
import { EventKeyboard, Input, KeyCode, input, sys } from 'cc';

import type { InputAction, InputManager } from './input-manager';

export class InputAdapter {
  private readonly manager: InputManager;
  private attached = false;

  constructor(manager: InputManager) {
    this.manager = manager;
  }

  attach(): void {
    if (this.attached) return;
    this.attached = true;
    // 用 `this` 作为 target 传入，detach 时才能精确解绑同一个引用；
    // 解绑时漏掉 target 是这类监听最常见的泄漏来源。
    input.on(Input.EventType.KEY_DOWN, this.onKeyDown, this);
    if (sys.isNative) this.bindNativeBack();
  }

  detach(): void {
    if (!this.attached) return;
    this.attached = false;
    input.off(Input.EventType.KEY_DOWN, this.onKeyDown, this);
  }

  /**
   * 屏幕上的返回按钮也走这里，而不是直接调 `flow.back()`。
   * 理由：物理返回键和屏幕返回键必须表现一致，否则「手机能退、电脑不能退」
   * 这种差异会在测试时变成 bug 报告。
   */
  send(action: InputAction): void {
    this.manager.dispatch(action);
  }

  private onKeyDown(e: EventKeyboard): void {
    switch (e.keyCode) {
      case KeyCode.ESCAPE:
        this.send('back');
        break;
      case KeyCode.ENTER:
        this.send('confirm');
        break;
      default:
        break;
    }
  }

  /**
   * 安卓 / 鸿蒙的物理返回键。
   * 3.x 的 `native.on('back-pressed')` 在部分小版本上签名有变，
   * 这里用可选链 + try 兜住：Web 构建根本走不到这段，不该为它赔上一次崩溃。
   */
  private bindNativeBack(): void {
    try {
      const nativeApi = (globalThis as unknown as { native?: { on?: Function } }).native;
      if (nativeApi && typeof nativeApi.on === 'function') {
        nativeApi.on('back-pressed', () => this.send('back'));
      }
    } catch {
      // 非原生平台或 API 不可用，忽略即可
    }
  }
}
