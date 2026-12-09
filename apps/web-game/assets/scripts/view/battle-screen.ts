/**
 * 战斗界面（T-36 / ADR-034）
 *
 * **1v1 单挑**：场上有且只有一个人，其余 5 个在背包里。
 * 这不是缩小版团战，是另一套玩法——所以版面上也必须是「一个大卡 + 一排候补」，
 * 而不是 12 张卡平铺。上一版平铺让玩家以为 6 个人同时在打（当时的群体技能确实
 * 会打到候补席），现在目标解析已收敛到活跃位。
 *
 * 版面自上而下：回合标题 → 双方大卡 + VS → 双方候补席 → 战报 → 指令条。
 *
 * 两条来自服务端的硬约束，界面必须照着做：
 *   1. 指令列表**只能来自 `view.legalActions`**。本地拼一套规则就会与服务端漂移，
 *      表现为「按钮是亮的，点了被拒」——最伤信任的一种 bug。
 *   2. 候补席能不能点（换将），由 `swap` 动作的 `targetSlots` 决定，不是本地判断。
 */
import { Color, Node } from 'cc';

import { formatEvent, recentEvents } from '../battle/battle-log';
import type { BattleSnapshot, Intent } from '../battle/battle-session';
import type {
  BattleLegalAction,
  BattleSettlementView,
  BattleUnitView,
  BattleView,
} from '../ports/types';
import { PALETTE, uiBackdrop, uiBar, uiButton, uiLabel, uiNode, uiPanel } from './ui-kit';

export interface BattleScreenHandlers {
  /** 玩家点了某个指令（已翻译成意图） */
  onAction: (intent: Intent) => void;
  /** 结算后返回主城 */
  onLeave: () => void;
  /** 版本落后：重新同步 */
  onResync: () => void;
}

const ARM_NAMES: Record<string, string> = {
  spear: '枪',
  cavalry: '骑',
  bow: '弓',
  strategy: '谋',
  siege: '械',
  exotic: '异',
};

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

function tagsOf(unit: BattleUnitView): string {
  const marks: string[] = [];
  if (unit.defending) marks.push('防御中');
  if (unit.shield > 0) marks.push(`盾 ${unit.shield}`);
  for (const s of unit.statuses) marks.push(STATUS_NAMES[s] ?? s);
  return marks.join(' · ');
}

/** 场上的那个人：大卡。空位画「已无将可战」，而不是留白让人猜 */
function activeCard(unit: BattleUnitView | null, side: 'ally' | 'enemy', width: number, height: number): Node {
  const card = uiPanel(width, height, {
    edge: !unit ? PALETTE.dim2 : side === 'ally' ? PALETTE.ally : PALETTE.enemy,
    fill: new Color(24, 22, 20, 255),
  });

  if (!unit) {
    card.addChild(uiLabel('已无将可战', { fontSize: 24, color: PALETTE.dim2, width: width - 24 }));
    return card;
  }

  const heading = uiLabel(unit.name, {
    fontSize: 30,
    bold: true,
    color: PALETTE.ink,
    width: width - 130,
    align: 'left',
  });
  heading.setPosition(-width / 2 + 90, height / 2 - 34, 0);
  card.addChild(heading);

  const arm = uiLabel(ARM_NAMES[unit.arm] ?? unit.arm, {
    fontSize: 18,
    color: PALETTE.dim,
    width: 40,
    align: 'right',
  });
  arm.setPosition(width / 2 - 30, height / 2 - 34, 0);
  card.addChild(arm);

  const ratio = unit.maxTroops > 0 ? unit.troops / unit.maxTroops : 0;
  const bar = uiBar(width - 40, 16, ratio, side === 'ally' ? PALETTE.ally : PALETTE.enemy);
  bar.setPosition(0, height / 2 - 72, 0);
  card.addChild(bar);

  const hp = uiLabel(`${unit.troops} / ${unit.maxTroops}`, {
    fontSize: 16,
    color: PALETTE.dim,
    width: width - 40,
    align: 'left',
  });
  hp.setPosition(0, height / 2 - 96, 0);
  card.addChild(hp);

  const morale = uiLabel(`士气 ${moralePips(unit.morale)}`, {
    fontSize: 16,
    color: PALETTE.accent,
    width: width - 40,
    align: 'left',
  });
  morale.setPosition(0, height / 2 - 122, 0);
  card.addChild(morale);

  const tags = tagsOf(unit);
  if (tags) {
    const t = uiLabel(tags, { fontSize: 15, color: PALETTE.shield, width: width - 40, align: 'left' });
    t.setPosition(0, height / 2 - 146, 0);
    card.addChild(t);
  }

  return card;
}

/**
 * 候补席：一排小格子。
 *
 * **可点即换将**——这是赛尔号的手感：换人不是点「换将」按钮再选人，而是直接点那个人。
 * 能不能点由 `swapLegal` 决定（服务端给的 targetSlots 里有没有这个槽）。
 */
function benchStrip(
  units: BattleUnitView[],
  activeSlot: number,
  side: 'ally' | 'enemy',
  swapLegal: Set<number>,
  onSwap: (slot: number) => void,
): Node[] {
  return units
    .filter((u) => u.side === side && u.slot !== activeSlot)
    .sort((a, b) => a.slot - b.slot)
    .map((u) => {
      const width = 78;
      const height = 62;
      const clickable = side === 'ally' && u.alive && swapLegal.has(u.slot);
      const chip = uiPanel(width, height, {
        edge: !u.alive ? PALETTE.dim2 : clickable ? PALETTE.accent : PALETTE.panelEdge,
        radius: 6,
      });

      const name = uiLabel(u.name, {
        fontSize: 15,
        color: u.alive ? PALETTE.ink : PALETTE.dim2,
        width: width - 8,
      });
      name.setPosition(0, 14, 0);
      chip.addChild(name);

      const ratio = u.maxTroops > 0 ? u.troops / u.maxTroops : 0;
      const bar = uiBar(width - 12, 6, ratio, u.alive ? PALETTE.ally : PALETTE.dim2);
      bar.setPosition(0, -4, 0);
      chip.addChild(bar);

      const hp = uiLabel(u.alive ? String(u.troops) : '阵亡', {
        fontSize: 12,
        color: PALETTE.dim,
        width: width - 8,
      });
      hp.setPosition(0, -20, 0);
      chip.addChild(hp);

      if (clickable) chip.on(Node.EventType.TOUCH_END, () => onSwap(u.slot), chip);
      return chip;
    });
}

/** 一个动作按钮的副标题：冷却 / 士气 / 不可用原因 */
function actionSub(action: BattleLegalAction): string | undefined {
  if (!action.legal) {
    if (action.reason === 'skill_cooling') return `冷却 ${action.cooldown ?? 0}`;
    if (action.reason === 'morale_insufficient') return '士气不足';
    return '不可用';
  }
  if (action.cooldown && action.cooldown > 0) return `冷却 ${action.cooldown}`;
  if (action.moraleCost > 0) return `士气 ${action.moraleCost}`;
  return undefined;
}

function actionEdge(action: BattleLegalAction): Color {
  if (action.action === 'attack') return PALETTE.ally;
  if (action.action === 'defend') return PALETTE.buttonEdge;
  return PALETTE.accent;
}

/**
 * 指令条（3 列 × 2 行）。
 *
 * 不含「换将」按钮：换将改为**点候补席**。留一个按钮反而让玩家多点一次，
 * 而且按钮里还要再选人——那是编队界面的活。
 */
function actionBar(view: BattleView, canAct: boolean, handlers: BattleScreenHandlers): Node[] {
  const order: Record<string, number> = { attack: 0, defend: 1, skill: 2, awaken: 3 };
  const sorted = [...view.legalActions]
    .filter((a) => a.action !== 'swap')
    .sort((a, b) => (order[a.action] ?? 9) - (order[b.action] ?? 9));

  return sorted.map((action, index) => {
    const enabled = canAct && action.legal;
    const button = uiButton(
      action.label,
      () => {
        if (action.action === 'attack') handlers.onAction({ kind: 'attack' });
        else if (action.action === 'defend') handlers.onAction({ kind: 'defend' });
        else if (action.skillId) {
          handlers.onAction({
            kind: 'skill',
            skillId: action.skillId,
            awaken: action.action === 'awaken',
          });
        }
      },
      {
        width: 150,
        height: 52,
        fontSize: 19,
        enabled,
        edge: actionEdge(action),
        ...(actionSub(action) ? { sub: actionSub(action) as string } : {}),
      },
    );
    button.setPosition(-160 + (index % 3) * 160, -30 - Math.floor(index / 3) * 58, 0);
    return button;
  });
}

/**
 * 一屏战斗。
 *
 * `settled` 时不再画指令条，改画结算面板——两套东西同时出现（按钮还能点 + 已经显示胜负）
 * 是最典型的错位状态。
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

  const header = uiLabel(`第 ${view.round} 回合   我军 ${allyAlive} 人 / 敌军 ${enemyAlive} 人`, {
    fontSize: 24,
    color: PALETTE.accent,
    bold: true,
    width: 700,
  });
  header.setPosition(0, height / 2 - 24, 0);
  page.addChild(header);

  const activeOf = (side: 'ally' | 'enemy'): BattleUnitView | null => {
    const slot = view.activeSlot[side];
    const unit = view.units.find((u) => u.side === side && u.slot === slot);
    return unit && unit.alive ? unit : null;
  };

  // 场上两人：大卡
  const cardW = 420;
  const cardH = 176;
  const allyCard = activeCard(activeOf('ally'), 'ally', cardW, cardH);
  allyCard.setPosition(-248, 176, 0);
  page.addChild(allyCard);

  const enemyCard = activeCard(activeOf('enemy'), 'enemy', cardW, cardH);
  enemyCard.setPosition(248, 176, 0);
  page.addChild(enemyCard);

  const vs = uiLabel('VS', { fontSize: 26, bold: true, color: PALETTE.dim });
  vs.setPosition(0, 176, 0);
  page.addChild(vs);

  // 候补席
  const swapAction = view.legalActions.find((a) => a.action === 'swap');
  const swapLegal = new Set<number>(
    snapshot.phase === 'my_turn' && swapAction?.legal ? swapAction.targetSlots : [],
  );
  const onSwap = (slot: number): void => handlers.onAction({ kind: 'swap', slot });

  benchStrip(view.units, view.activeSlot.ally, 'ally', swapLegal, onSwap).forEach((chip, i) => {
    chip.setPosition(-248 + (i - 2) * 86, 48, 0);
    page.addChild(chip);
  });
  // 敌方候补不可点，只作情报
  benchStrip(view.units, view.activeSlot.enemy, 'enemy', new Set(), onSwap).forEach((chip, i) => {
    chip.setPosition(248 + (i - 2) * 86, 48, 0);
    page.addChild(chip);
  });

  const swapHint = uiLabel(
    swapLegal.size > 0 ? '点我方候补即可换将 · 换将会结束本回合' : ' ',
    { fontSize: 13, color: PALETTE.dim, width: 420 },
  );
  swapHint.setPosition(-248, 4, 0);
  page.addChild(swapHint);

  // 战报
  const logPanel = uiPanel(900, 104, { fill: new Color(20, 18, 16, 255) });
  logPanel.setPosition(0, -86, 0);
  page.addChild(logPanel);

  const recent = recentEvents(snapshot.log, 4);
  recent.forEach((event, i) => {
    const line = uiLabel(formatEvent(event), {
      fontSize: 14,
      color: i === recent.length - 1 ? PALETTE.ink : PALETTE.dim,
      width: 880,
      align: 'left',
    });
    line.setPosition(0, -56 - i * 22, 0);
    page.addChild(line);
  });

  if (snapshot.phase === 'settled' && snapshot.settlement) {
    const panel = settlementPanel(snapshot.settlement, handlers);
    panel.setPosition(0, 0, 0);
    page.addChild(panel);
  } else {
    for (const button of actionBar(view, snapshot.phase === 'my_turn', handlers)) {
      button.setPosition(button.position.x, -176 + button.position.y, 0);
      page.addChild(button);
    }

    const hint =
      snapshot.phase === 'busy'
        ? '正在结算这一步…'
        : snapshot.phase === 'finished'
          ? '敌方回合 / 战斗已结束，等待结算…'
          : `轮到我方 ${activeOf('ally')?.name ?? ''} 行动`;
    const hintNode = uiLabel(hint, { fontSize: 15, color: PALETTE.dim, width: 900 });
    hintNode.setPosition(0, -296, 0);
    page.addChild(hintNode);
  }

  if (snapshot.error) {
    const error = uiLabel(`操作失败：${snapshot.error}`, {
      fontSize: 14,
      color: PALETTE.warn,
      width: 900,
    });
    error.setPosition(0, -316, 0);
    page.addChild(error);

    if (snapshot.needsResync) {
      const resync = uiButton('重新同步', handlers.onResync, { width: 180, height: 40, fontSize: 16 });
      resync.setPosition(0, -350, 0);
      page.addChild(resync);
    }
  }

  parent.addChild(page);
  return page;
}

/** 结算面板：胜负 + 星级 + 首通掉落 + 返回主城 */
function settlementPanel(settlement: BattleSettlementView, handlers: BattleScreenHandlers): Node {
  const width = 460;
  const height = 280;
  const panel = uiPanel(width, height, { edge: PALETTE.accent, fill: new Color(20, 18, 16, 250) });

  const title = settlement.outcome === 'win' ? '大捷' : settlement.outcome === 'draw' ? '平局' : '败退';
  const tone =
    settlement.outcome === 'win' ? PALETTE.accent : settlement.outcome === 'draw' ? PALETTE.dim : PALETTE.warn;

  const heading = uiLabel(title, { fontSize: 42, bold: true, color: tone });
  heading.setPosition(0, height / 2 - 56, 0);
  panel.addChild(heading);

  const stars = uiLabel(
    settlement.outcome === 'win' ? '★'.repeat(settlement.stars) + '☆'.repeat(3 - settlement.stars) : '未获星',
    { fontSize: 28, color: PALETTE.accent },
  );
  stars.setPosition(0, height / 2 - 106, 0);
  panel.addChild(stars);

  const dropText =
    settlement.drops.length === 0
      ? settlement.firstClear
        ? '首通奖励已发放'
        : '无掉落'
      : settlement.drops.map((d) => `${d.assetId} ×${d.amount}`).join('  ');
  const drops = uiLabel(dropText, { fontSize: 17, color: PALETTE.ink, width: width - 40 });
  drops.setPosition(0, 6, 0);
  panel.addChild(drops);

  const back = uiButton('返回主城', handlers.onLeave, { width: 220, height: 56, fontSize: 22 });
  back.setPosition(0, -height / 2 + 50, 0);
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
