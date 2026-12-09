/**
 * 战斗界面（T-36）
 *
 * 三栏布局：左我军 / 中战报 / 右敌军，底部指令条。
 * 选三栏不是因为好看，是因为**这条战斗是 1v1 车道 + 候补队**：
 * 同一时刻只有两个人真正在打，玩家需要随时看清「谁在场、谁在候补、还剩多少兵」。
 * 竖排卡片是唯一能把 6+6 个单位同时摆明白的排法。
 *
 * 两条来自服务端的硬约束，界面必须照着做：
 *   1. 指令列表**只能来自 `view.legalActions`**。本地拼一套规则就会和服务端漂移，
 *      表现为「按钮是亮的，点了被拒」——最伤信任的一种 bug。
 *   2. 事件要按 `side + slot` 找人，不能只按 slot：我方 0 号与敌方 0 号同时存在。
 */
import { Color, Node } from 'cc';

import type { BattleEvent, BattleLegalAction, BattleSettlementView, BattleUnitView, BattleView } from '../ports/types';
import type { BattleSnapshot, Intent } from '../battle/battle-session';
import { PALETTE, uiBackdrop, uiBar, uiButton, uiLabel, uiNode, uiPanel } from './ui-kit';

export interface BattleScreenHandlers {
  /** 玩家点了某个指令（已翻译成意图） */
  onAction: (intent: Intent) => void;
  /** 结算后返回主城 */
  onLeave: () => void;
  /** 版本落后：重新同步 */
  onResync: () => void;
}

const STATUS_NAMES: Record<string, string> = {
  burn: '灼烧',
  poison: '中毒',
  bleed: '流血',
  stun: '震慑',
  taunt: '嘲讽',
  shield: '护盾',
};

const MORALE_MAX = 5;

function moralePips(morale: number): string {
  const filled = Math.max(0, Math.min(MORALE_MAX, morale));
  return '●'.repeat(filled) + '○'.repeat(MORALE_MAX - filled);
}

function unitBanner(unit: BattleUnitView): string {
  const marks: string[] = [];
  if (unit.defending) marks.push('防御');
  if (unit.shield > 0) marks.push(`盾${unit.shield}`);
  for (const s of unit.statuses) marks.push(STATUS_NAMES[s] ?? s);
  return marks.join(' · ');
}

/**
 * 单位卡：名字 / 兵力条 / 士气 / 状态。
 *
 * 阵亡单位不隐藏而是画灰——隐藏会让「我方 6 人还剩几个」这件事失去参照，
 * 玩家会误以为队伍本来就只有 5 个人。
 */
function unitCard(unit: BattleUnitView, isActive: boolean): Node {
  const width = 300;
  const height = 72;
  const edge = !unit.alive ? PALETTE.dim2 : isActive ? PALETTE.accent : PALETTE.panelEdge;
  const card = uiPanel(width, height, { edge });

  const tone = unit.alive ? PALETTE.ink : PALETTE.dim2;
  const name = uiLabel(`${unit.slot + 1} ${unit.name}`, {
    fontSize: 18,
    color: tone,
    width: 150,
    align: 'left',
  });
  name.setPosition(-width / 2 + 82, 22, 0);
  card.addChild(name);

  const troops = uiLabel(`${unit.troops}/${unit.maxTroops}`, {
    fontSize: 13,
    color: unit.alive ? PALETTE.dim : PALETTE.dim2,
    width: 110,
    align: 'right',
  });
  troops.setPosition(width / 2 - 58, 22, 0);
  card.addChild(troops);

  const ratio = unit.maxTroops > 0 ? unit.troops / unit.maxTroops : 0;
  const bar = uiBar(width - 24, 8, ratio, unit.side === 'ally' ? PALETTE.ally : PALETTE.enemy);
  bar.setPosition(0, 2, 0);
  card.addChild(bar);

  const morale = uiLabel(`士气 ${moralePips(unit.morale)}`, {
    fontSize: 12,
    color: PALETTE.dim,
    width: 140,
    align: 'left',
  });
  morale.setPosition(-width / 2 + 74, -22, 0);
  card.addChild(morale);

  const marks = uiLabel(unitBanner(unit), {
    fontSize: 12,
    color: unit.alive ? PALETTE.shield : PALETTE.dim2,
    width: 150,
    align: 'right',
  });
  marks.setPosition(width / 2 - 78, -22, 0);
  card.addChild(marks);

  return card;
}

function columnOf(units: BattleUnitView[], side: 'ally' | 'enemy', activeSlot: number): Node[] {
  return units
    .filter((u) => u.side === side)
    .sort((a, b) => a.slot - b.slot)
    .map((u) => unitCard(u, u.slot === activeSlot && u.alive));
}

/** 战报一行。带 value 的事件把数字放进括号，方便对账（玩家报「伤害不对」时能一眼看到） */
export function formatEvent(event: BattleEvent): string {
  const who = event.side === 'ally' ? '我' : event.side === 'enemy' ? '敌' : '';
  const text = event.text ?? event.phase;
  const value = event.value !== undefined ? `（${event.value}）` : '';
  return who ? `${who}·${text}${value}` : `${text}${value}`;
}

/**
 * 换将目标：在合法候补里取兵力最多的一个。
 *
 * Demo 阶段不给玩家选：选人面板是编队界面（T-35）的活，
 * 这里如果有 5 个按钮反而挤掉技能的点击面积。口径写在这里，等 T-35 换掉。
 */
function pickSwapSlot(action: BattleLegalAction, view: BattleView): number | null {
  const candidates = view.units.filter(
    (u) => u.side === 'ally' && u.alive && action.targetSlots.includes(u.slot),
  );
  if (candidates.length === 0) return null;
  return candidates.reduce((best, u) => (u.troops > best.troops ? u : best)).slot;
}

function actionSub(action: BattleLegalAction): string | undefined {
  if (!action.legal) return action.reason === 'skill_cooling' ? `冷却 ${action.cooldown ?? 0}` : '不可用';
  if (action.cooldown && action.cooldown > 0) return `冷却 ${action.cooldown}`;
  if (action.moraleCost > 0) return `士气 ${action.moraleCost}`;
  return undefined;
}

function actionEdge(action: BattleLegalAction): Color {
  if (action.action === 'attack') return PALETTE.ally;
  if (action.action === 'swap') return PALETTE.shield;
  return PALETTE.buttonEdge;
}

/**
 * 指令条。
 *
 * 按钮顺序固定为 普攻 → 防御 → 技能 → 换将，不跟服务端返回顺序：
 * 服务端顺序反映的是规则实现顺序，而玩家按肌肉记忆找「第一个是普攻」。
 */
function actionBar(
  view: BattleView,
  canAct: boolean,
  handlers: BattleScreenHandlers,
): Node[] {
  const order: Record<string, number> = { attack: 0, defend: 1, skill: 2, awaken: 3, swap: 4 };
  const sorted = [...view.legalActions].sort(
    (a, b) => (order[a.action] ?? 9) - (order[b.action] ?? 9),
  );

  const nodes: Node[] = [];
  sorted.forEach((action, index) => {
    const label =
      action.action === 'swap' ? `换将` : action.label;
    const enabled = canAct && action.legal && (action.action !== 'swap' || pickSwapSlot(action, view) !== null);

    const button = uiButton(
      label,
      () => {
        if (action.action === 'attack') handlers.onAction({ kind: 'attack' });
        else if (action.action === 'defend') handlers.onAction({ kind: 'defend' });
        else if (action.action === 'swap') {
          const slot = pickSwapSlot(action, view);
          if (slot !== null) handlers.onAction({ kind: 'swap', slot });
        } else if (action.skillId) {
          handlers.onAction({
            kind: 'skill',
            skillId: action.skillId,
            awaken: action.action === 'awaken',
          });
        }
      },
      {
        width: 140,
        height: 56,
        fontSize: 20,
        enabled,
        edge: actionEdge(action),
        ...(actionSub(action) ? { sub: actionSub(action) as string } : {}),
      },
    );
    // 一行最多 6 个：970 宽的一行正好排满 6×140 + 5×10
    button.setPosition(-375 + index * 150, 0, 0);
    nodes.push(button);
  });

  return nodes;
}

/**
 * 一屏战斗。
 *
 * `snapshot.phase === 'settled'` 时不再画指令条，改画结算面板——
 * 两套东西同时出现在屏幕上（按钮还能点、同时显示胜负）是最典型的错位状态。
 */
export function buildBattleScreen(
  parent: Node,
  snapshot: BattleSnapshot,
  handlers: BattleScreenHandlers,
): Node {
  const width = 960;
  const height = 640;
  const page = uiNode('Page:battle', width, height);
  page.addChild(uiBackdrop(width, height));

  const view = snapshot.view;
  const allyAlive = view.units.filter((u) => u.side === 'ally' && u.alive).length;
  const enemyAlive = view.units.filter((u) => u.side === 'enemy' && u.alive).length;

  const header = uiLabel(`第 ${view.round} 回合   我军 ${allyAlive} / 敌军 ${enemyAlive}`, {
    fontSize: 26,
    color: PALETTE.accent,
    bold: true,
    width: 700,
  });
  header.setPosition(0, height / 2 - 26, 0);
  page.addChild(header);

  // 左右两列：卡片按槽位排序，位置不随谁先动而跳动
  const cardTop = 205;
  const cardStep = 80;
  columnOf(view.units, 'ally', view.activeSlot.ally).forEach((card, i) => {
    card.setPosition(-320, cardTop - i * cardStep, 0);
    page.addChild(card);
  });
  columnOf(view.units, 'enemy', view.activeSlot.enemy).forEach((card, i) => {
    card.setPosition(320, cardTop - i * cardStep, 0);
    page.addChild(card);
  });

  // 中间战报
  const logPanel = uiPanel(280, 340, { fill: new Color(20, 18, 16, 255) });
  logPanel.setPosition(0, 30, 0);
  page.addChild(logPanel);

  const recent = snapshot.log.slice(-11);
  recent.forEach((event, i) => {
    const line = uiLabel(formatEvent(event), {
      fontSize: 14,
      color: i === recent.length - 1 ? PALETTE.ink : PALETTE.dim,
      width: 258,
      align: 'left',
    });
    line.setPosition(0, 180 - i * 26, 0);
    page.addChild(line);
  });

  if (snapshot.phase === 'settled' && snapshot.settlement) {
    const panel = settlementPanel(snapshot.settlement, handlers);
    panel.setPosition(0, 0, 0);
    page.addChild(panel);
  } else {
    for (const button of actionBar(view, snapshot.phase === 'my_turn', handlers)) {
      button.setPosition(button.position.x, -235, 0);
      page.addChild(button);
    }

    const hint =
      snapshot.phase === 'busy'
        ? '正在结算这一步…'
        : snapshot.phase === 'finished'
          ? '敌方回合 / 战斗已结束，等待结算…'
          : `轮到我方 第 ${(view.nextActor?.slot ?? 0) + 1} 位行动`;
    const hintNode = uiLabel(hint, { fontSize: 16, color: PALETTE.dim, width: 900 });
    hintNode.setPosition(0, -290, 0);
    page.addChild(hintNode);
  }

  if (snapshot.error) {
    const error = uiLabel(`操作失败：${snapshot.error}`, {
      fontSize: 15,
      color: PALETTE.warn,
      width: 900,
    });
    error.setPosition(0, snapshot.needsResync ? -344 : -316, 0);
    page.addChild(error);

    if (snapshot.needsResync) {
      const resync = uiButton('重新同步', handlers.onResync, { width: 180, height: 44, fontSize: 18 });
      resync.setPosition(0, -312, 0);
      page.addChild(resync);
    }
  }

  parent.addChild(page);
  return page;
}
/** 结算面板：胜负 + 星级 + 首通掉落 + 返回主城 */
function settlementPanel(settlement: BattleSettlementView, handlers: BattleScreenHandlers): Node {
  const width = 480;
  const height = 300;
  const panel = uiPanel(width, height, { edge: PALETTE.accent });

  const title =
    settlement.outcome === 'win' ? '大捷' : settlement.outcome === 'draw' ? '平局' : '败退';
  const tone = settlement.outcome === 'win' ? PALETTE.accent : settlement.outcome === 'draw' ? PALETTE.dim : PALETTE.warn;

  const heading = uiLabel(title, { fontSize: 44, bold: true, color: tone });
  heading.setPosition(0, height / 2 - 60, 0);
  panel.addChild(heading);

  const stars = uiLabel(
    settlement.outcome === 'win' ? '★'.repeat(settlement.stars) + '☆'.repeat(3 - settlement.stars) : '未获星',
    { fontSize: 30, color: PALETTE.accent },
  );
  stars.setPosition(0, height / 2 - 115, 0);
  panel.addChild(stars);

  const dropText =
    settlement.drops.length === 0
      ? settlement.firstClear
        ? '首通奖励已发放'
        : '无掉落'
      : settlement.drops.map((d) => `${d.assetId} ×${d.amount}`).join('  ');
  const drops = uiLabel(dropText, { fontSize: 18, color: PALETTE.ink, width: width - 40 });
  drops.setPosition(0, 10, 0);
  panel.addChild(drops);

  const back = uiButton('返回主城', handlers.onLeave, { width: 240, height: 62, fontSize: 24 });
  back.setPosition(0, -height / 2 + 56, 0);
  panel.addChild(back);

  return panel;
}

/** 开战中的过渡页：请求在飞的时候不能给一块白屏让人以为卡死了 */
export function buildBattlePendingScreen(parent: Node, label: string, detail?: string): Node {
  const page = uiNode('Page:battle-pending', 960, 640);
  page.addChild(uiBackdrop(960, 640));

  const heading = uiLabel('出征', { fontSize: 40, bold: true, color: PALETTE.accent });
  heading.setPosition(0, 120, 0);
  page.addChild(heading);

  const body = uiLabel(label, { fontSize: 22, color: PALETTE.ink, width: 760 });
  body.setPosition(0, 40, 0);
  page.addChild(body);

  if (detail) {
    const sub = uiLabel(detail, { fontSize: 16, color: PALETTE.dim, width: 760 });
    sub.setPosition(0, -10, 0);
    page.addChild(sub);
  }

  parent.addChild(page);
  return page;
}
