/**
 * 界面装配（T-33）
 *
 * 每个函数只做一件事：把某一页的节点搭出来挂到 parent 上，返回根节点。
 * 页面之间**不互相引用**——跳转一律通过回调交回给 Bootstrap，
 * 否则「Boot 认识主城、主城认识图鉴」这种环形依赖会在第 8 个界面时失控。
 *
 * 这里刻意没有任何网络请求：T-33 的验收是「Boot → 主城能跳转」，
 * 把接口塞进来会让这一层的失败原因变得不可分辨（是界面错了还是接口挂了）。
 */
import { Node, UITransform } from 'cc';

import { PALETTE, uiBackdrop, uiButton, uiLabel, uiNode } from './ui-kit';

export interface ScreenHandlers {
  onEnterCity: () => void;
  onOpenCodex: () => void;
  onBackToCity: () => void;
}

function designSize(parent: Node): { width: number; height: number } {
  const transform = parent.getComponent(UITransform);
  // Canvas 在 3.8 里由 Widget 拉伸到设计分辨率；拿不到就退回 960×640
  return { width: transform?.width || 960, height: transform?.height || 640 };
}

/** 每页共用的外壳：底色 + 标题，避免三个页面各画一遍 */
function shell(parent: Node, title: string, subtitle: string): Node {
  const { width, height } = designSize(parent);
  const page = uiNode(`Page:${title}`, width, height);
  page.addChild(uiBackdrop(width, height));

  const heading = uiLabel(title, { fontSize: 52, bold: true, color: PALETTE.accent });
  heading.setPosition(0, height / 2 - 110, 0);
  page.addChild(heading);

  const sub = uiLabel(subtitle, { fontSize: 20, color: PALETTE.dim, width: width - 80 });
  sub.setPosition(0, height / 2 - 165, 0);
  page.addChild(sub);

  parent.addChild(page);
  return page;
}

export function buildBootScreen(parent: Node, handlers: ScreenHandlers): Node {
  const page = shell(parent, '三国陷阵', '垂直切片 Demo · 客户端已连通服务端前的第一屏');

  const hint = uiLabel('Enter 确认 · Esc 返回', { fontSize: 18, color: PALETTE.dim });
  hint.setPosition(0, -60, 0);
  page.addChild(hint);

  const enter = uiButton('进入主城', handlers.onEnterCity, { width: 300, height: 72, fontSize: 28 });
  enter.setPosition(0, -150, 0);
  page.addChild(enter);

  return page;
}

export function buildMainCityScreen(parent: Node, handlers: ScreenHandlers): Node {
  const page = shell(parent, '主城', '此处是页面栈的根：ESC 不该把它关掉');

  const codex = uiButton('图鉴（试跳转）', handlers.onOpenCodex, { width: 320, height: 72 });
  codex.setPosition(0, 20, 0);
  page.addChild(codex);

  const note = uiLabel('战斗页尚未接入：T-34 才做战斗界面', { fontSize: 18, color: PALETTE.dim });
  note.setPosition(0, -70, 0);
  page.addChild(note);

  return page;
}

export function buildCodexScreen(parent: Node, handlers: ScreenHandlers): Node {
  const page = shell(parent, '图鉴', '叠在主城之上的子页：Esc 与「返回」都应回到主城');

  const body = uiLabel('武将 8 · 技能 11 · 状态 5（来自 content 配置）', {
    fontSize: 22,
    color: PALETTE.ink,
    width: 720,
  });
  body.setPosition(0, 20, 0);
  page.addChild(body);

  const back = uiButton('返回主城', handlers.onBackToCity, { width: 260, height: 68 });
  back.setPosition(0, -110, 0);
  page.addChild(back);

  return page;
}
