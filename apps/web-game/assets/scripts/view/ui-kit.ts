/**
 * 极简 UI 工具（T-33）
 *
 * 为什么全用代码搭界面，而不是做预制体：
 *   预制体（.prefab）是二进制化的场景 JSON，**只能由编辑器产生**。
 *   本机没有第二个人能打开编辑器review，AI 也无法校验预制体是否画对。
 *   用代码搭，节点树就是可读、可 diff、可单测的文本。
 *
 *   Demo 阶段这套「代码即界面」足够跑通流程；进入美术阶段后
 *   再把这里换成预制体加载，替换面只有本文件 + screens.ts。
 *
 * 一个必须记住的坑：`new Node()` 的 layer 是 DEFAULT，而 Canvas 的相机只渲染
 * UI_2D。忘记改 layer 的表现是「代码全跑了，屏幕上什么都没有」——
 * 这是 3.x 里最容易误判成「引擎没刷新」的 bug。
 */
import { Color, Graphics, Label, Layers, Node, UITransform } from 'cc';

export const UI_LAYER = Layers.Enum.UI_2D;

export const PALETTE = {
  ink: new Color(232, 226, 210, 255),
  dim: new Color(150, 142, 128, 255),
  panel: new Color(28, 26, 24, 255),
  panelEdge: new Color(96, 86, 70, 255),
  button: new Color(58, 50, 40, 255),
  buttonEdge: new Color(158, 132, 86, 255),
  accent: new Color(198, 156, 84, 255),
  warn: new Color(206, 112, 84, 255),
} as const;

/** 建一个空的 UI 节点（layer 必须是 UI_2D，否则相机看不见） */
export function uiNode(name: string, width = 0, height = 0): Node {
  const node = new Node(name);
  node.layer = UI_LAYER;
  const transform = node.addComponent(UITransform);
  if (width > 0 || height > 0) transform.setContentSize(width, height);
  return node;
}

export interface LabelOptions {
  fontSize?: number;
  color?: Color;
  bold?: boolean;
  width?: number;
}

export function uiLabel(text: string, options: LabelOptions = {}): Node {
  const { fontSize = 26, color = PALETTE.ink, bold = false, width = 0 } = options;
  const node = uiNode(`Label:${text}`, width, fontSize + 8);
  const label = node.addComponent(Label);
  label.string = text;
  label.fontSize = fontSize;
  label.lineHeight = Math.round(fontSize * 1.3);
  label.color = color;
  label.isBold = bold;
  label.horizontalAlign = Label.HorizontalAlign.CENTER;
  label.verticalAlign = Label.VerticalAlign.CENTER;
  if (width > 0) {
    label.overflow = Label.Overflow.SHRINK;
  }
  return node;
}

export interface ButtonOptions {
  width?: number;
  height?: number;
  fontSize?: number;
}

/**
 * 按钮不用 cc.Button：那套组件要靠 SpriteFrame 才有视觉反馈。
 * Demo 阶段用 Graphics 画一个描边矩形 + Label，零美术依赖，且尺寸可控。
 */
export function uiButton(text: string, onClick: () => void, options: ButtonOptions = {}): Node {
  const { width = 240, height = 64, fontSize = 26 } = options;
  const node = uiNode(`Button:${text}`, width, height);

  const graphics = node.addComponent(Graphics);
  graphics.lineWidth = 2;
  graphics.fillColor = PALETTE.button;
  graphics.strokeColor = PALETTE.buttonEdge;
  graphics.roundRect(-width / 2, -height / 2, width, height, 10);
  graphics.fill();
  graphics.stroke();

  const label = uiLabel(text, { fontSize, color: PALETTE.ink, width: width - 16 });
  label.setPosition(0, 0, 0);
  node.addChild(label);

  // 用 TOUCH_END 而不是 TOUCH_START：手指按下滑走（想取消）时不该触发。
  // 这条在真机上比在浏览器里明显得多。
  node.on(Node.EventType.TOUCH_END, onClick, node);

  return node;
}

/** 铺满屏幕的底色块，避免 UI 直接压在白底上看不清 */
export function uiBackdrop(width: number, height: number): Node {
  const node = uiNode('Backdrop', width, height);
  const graphics = node.addComponent(Graphics);
  graphics.fillColor = PALETTE.panel;
  graphics.rect(-width / 2, -height / 2, width, height);
  graphics.fill();
  return node;
}
