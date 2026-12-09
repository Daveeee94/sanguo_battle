/**
 * 界面装配（T-33 / T-34）
 *
 * 每个函数只做一件事：把某一页的节点搭出来挂到 parent 上，返回根节点。
 * 页面之间**不互相引用**——跳转一律通过回调交回给 Bootstrap，
 * 否则「Boot 认识主城、主城认识图鉴」这种环形依赖会在第 8 个界面时失控。
 *
 * Boot 页多了一样东西：**连接状态**。
 * 因为 T-34 的验收就是「跑通一次游客登录并在日志里看到 traceId」，
 * 状态如果只存在 Console 里，玩家（和验收的人）看到的就只是一块静止的标题。
 * 把 traceId 显示在界面上，出问题时能直接把那串交给后端查。
 */
import { Node, UITransform } from 'cc';

import { PALETTE, uiBackdrop, uiButton, uiLabel, uiNode } from './ui-kit';

export type BootPhase = 'connecting' | 'ready' | 'error';

export interface BootStatus {
  phase: BootPhase;
  /** 一句话状态，直接显示在界面上 */
  label: string;
  /** traceId 之类的排查信息，小字 */
  detail?: string;
}

export interface ScreenHandlers {
  onEnterCity: () => void;
  onOpenCodex: () => void;
  onBackToCity: () => void;
  onRetryConnect: () => void;
  /** 整军：招募 + 上阵（第一次出征前的必要步骤） */
  onPrepareArmy: () => void;
  /** 出征：开战并进入战斗页 */
  onSortie: () => void;
}

/** 出征前的队伍状态，主城据此决定给哪个按钮 */
export interface ArmyStatus {
  ready: boolean;
  label: string;
  /** 按钮上的补充说明（消耗、失败原因等） */
  detail?: string;
  busy: boolean;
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

function phaseColor(phase: BootPhase) {
  if (phase === 'ready') return PALETTE.accent;
  if (phase === 'error') return PALETTE.warn;
  return PALETTE.dim;
}

export function buildBootScreen(parent: Node, handlers: ScreenHandlers, boot: BootStatus): Node {
  const page = shell(parent, '三国陷阵', '垂直切片 Demo · 第一屏');

  const status = uiLabel(boot.label, { fontSize: 22, color: phaseColor(boot.phase), width: 760 });
  status.setPosition(0, 10, 0);
  page.addChild(status);

  if (boot.detail) {
    const detail = uiLabel(boot.detail, { fontSize: 16, color: PALETTE.dim, width: 760 });
    detail.setPosition(0, -28, 0);
    page.addChild(detail);
  }

  const hint = uiLabel('Enter 确认 · Esc 返回', { fontSize: 16, color: PALETTE.dim });
  hint.setPosition(0, -80, 0);
  page.addChild(hint);

  if (boot.phase === 'ready') {
    const enter = uiButton('进入主城', handlers.onEnterCity, { width: 300, height: 72, fontSize: 28 });
    enter.setPosition(0, -170, 0);
    page.addChild(enter);
  } else if (boot.phase === 'error') {
    const retry = uiButton('重试连接', handlers.onRetryConnect, { width: 300, height: 72, fontSize: 28 });
    retry.setPosition(0, -170, 0);
    page.addChild(retry);
  } else {
    // 连接中不给按钮：能点但点了没反应，比没有按钮更让人困惑
    const waiting = uiLabel('连接中 · 请稍候', { fontSize: 20, color: PALETTE.dim });
    waiting.setPosition(0, -170, 0);
    page.addChild(waiting);
  }

  return page;
}

export function buildMainCityScreen(
  parent: Node,
  handlers: ScreenHandlers,
  boot: BootStatus,
  army: ArmyStatus,
): Node {
  const page = shell(parent, '主城', '页面栈的根：ESC 不该把它关掉');

  const who = uiLabel(boot.detail ? `已连接 · ${boot.detail}` : '已连接', {
    fontSize: 18,
    color: PALETTE.dim,
    width: 760,
  });
  who.setPosition(0, 130, 0);
  page.addChild(who);

  // 队伍状态：这一行是「为什么按钮点不了」的唯一解释，不能省
  const troop = uiLabel(army.label, {
    fontSize: 20,
    color: army.ready ? PALETTE.ally : PALETTE.dim,
    width: 760,
  });
  troop.setPosition(0, 78, 0);
  page.addChild(troop);

  const sortie = uiButton(
    '出征 · 第一章',
    handlers.onSortie,
    {
      width: 300,
      height: 76,
      fontSize: 26,
      enabled: army.ready && !army.busy,
      edge: PALETTE.accent,
    },
  );
  sortie.setPosition(0, 6, 0);
  page.addChild(sortie);

  if (!army.ready) {
    // 新号没有任何武将，直接点「出征」只会拿到一句编队未就绪。
    // 所以先把这一步显式做成按钮，并把消耗写在按钮上——自动替玩家花招贤令是不行的。
    const prepare = uiButton('整军（十连招募）', handlers.onPrepareArmy, {
      width: 300,
      height: 64,
      fontSize: 22,
      enabled: !army.busy,
      edge: PALETTE.shield,
    });
    prepare.setPosition(0, -74, 0);
    page.addChild(prepare);
  }

  const codex = uiButton('图鉴（试跳转）', handlers.onOpenCodex, { width: 300, height: 60, fontSize: 20 });
  codex.setPosition(0, army.ready ? -80 : -156, 0);
  page.addChild(codex);

  if (army.detail) {
    const detail = uiLabel(army.detail, { fontSize: 16, color: PALETTE.dim, width: 760 });
    detail.setPosition(0, -230, 0);
    page.addChild(detail);
  }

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
