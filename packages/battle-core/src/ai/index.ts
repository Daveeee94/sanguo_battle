/**
 * 自动战斗 AI（T-26）
 *
 * 三条硬约束：
 *   1. **只产出合法动作**——不是「尽量合法」，而是决策前先用 `listLegalActions` 过一遍，
 *      再交给 `validateCommand` 复查。AI 一旦能下非法指令，服务端就成了它的人质。
 *   2. **同输入同输出**——不掷骰、不看时钟、不遍历对象键的插入顺序。
 *      否则 T-30「双端对拍 1000 场」永远对不上，因为 AI 自己就是随机源。
 *   3. **决策理由要能读**——每个选择带 `why`。没有理由的 AI 出了怪招只能靠猜。
 *
 * 决策优先级（顺序即策略，改顺序等于改玩法）：
 *   斩杀 → 濒死换将 → 治疗 → 主动技 → 普攻 → 防御
 *
 * 为什么斩杀排在治疗前面：这个项目的战斗几乎总是打满 30 回合比兵力占比（实测见
 * `docs/00` 会话恢复卡），在这种赛制下**每一次减员都在直接改变判点结果**，
 * 而治疗只是把血补回来。先减员永远是更优解。
 */

import { benchOf, initOf, nextActor } from '../init';
import { computeDamage, combineDownBp } from '../formula';
import { listLegalActions, resolveTargets } from '../legal';
import { resolveRules } from '../rules';
import { step } from '../turn';
import type { BattleAction, BattleCommand, BattleState, SkillDef, UnitState } from '../types';

export interface ActionChoice {
  action: BattleAction;
  skillId?: string;
  swapSlot?: number;
  /** 人话理由，进日志与战斗回放的解释层 */
  why: string;
}

/** 濒死线：活跃位兵力低于初始的 30% 就该考虑换人 */
export const SWAP_THRESHOLD_BP = 3000;

/** 治疗线：友军兵力低于初始的 70% 才值得花一次行动去奶 */
export const HEAL_THRESHOLD_BP = 7000;

/**
 * 期望伤害：不含暴击、不含浮动，取中值。
 * AI 要的是「这一下能不能打死」，不是「这一下打出多少」，
 * 用期望值就够了；用上界会让它对着满血敌人也想斩杀。
 */
export function estimateDamage(state: BattleState, actor: UnitState, target: UnitState, def: SkillDef): number {
  const rules = resolveRules(state.init.rules);
  const atk = initOf(state, actor);
  const def0 = initOf(state, target);
  const downList = [
    target.damageTakenDownBp,
    ...(target.defending ? [rules.defendDamageDownBp] : []),
  ].filter((v) => v > 0);

  const perHit = computeDamage({
    attacker: { force: atk.stats.force, intellect: atk.stats.intellect },
    defender: { command: def0.stats.command, intellect: def0.stats.intellect },
    skill: { kind: def.kind, power: def.power },
    attackerArm: actor.arm,
    defenderArm: target.arm,
    counterMatrix: state.init.counterMatrix,
    aptitudeBp: 10000,
    critBp: 10000,
    varianceBp: 10000,
    damageTakenDownBp: combineDownBp(downList),
    damageTakenUpBp: target.damageTakenUpBp,
    rules,
  });
  return perHit * Math.max(1, Math.floor(def.hits ?? 1));
}

function skillOf(state: BattleState, actor: UnitState, skillId: string): SkillDef | undefined {
  return initOf(state, actor).skills[skillId];
}

/** 主目标：技能作用域解析出来的第一个敌对目标 */
function primaryTarget(state: BattleState, actor: UnitState, def: SkillDef): UnitState | undefined {
  const refs = resolveTargets(state, actor, def);
  const ref = refs.find((r) => r.side !== actor.side) ?? refs[0];
  if (!ref) return undefined;
  return state.units.find((u) => u.side === ref.side && u.slot === ref.slot && u.alive);
}

function ratioBp(unit: UnitState): number {
  return unit.maxTroops === 0 ? 0 : Math.floor((unit.troops * 10000) / unit.maxTroops);
}

/**
 * 选一个动作。返回 null 表示现在没有可行动的人（战斗结束或回合切换中）。
 */
export function chooseAction(state: BattleState): ActionChoice | null {
  if (state.status !== 'active') return null;
  const actor = nextActor(state);
  if (!actor) return null;

  const legal = listLegalActions(state, actor.slot).filter((a) => a.legal);
  if (legal.length === 0) return null;

  const skillsLegal = legal.filter((a) => a.action === 'skill' || a.action === 'awaken');

  // 1) 斩杀：优先用「最便宜的能打死」的那一招，省士气留给下一个回合
  let lethal: { choice: ActionChoice; cost: number; power: number } | null = null;
  for (const a of skillsLegal) {
    const def = a.skillId ? skillOf(state, actor, a.skillId) : undefined;
    if (!def || (def.kind !== 'physical' && def.kind !== 'strategic')) continue;
    const target = primaryTarget(state, actor, def);
    if (!target) continue;
    if (estimateDamage(state, actor, target, def) < target.troops) continue;
    const cost = def.moraleCost;
    const power = def.power;
    if (!lethal || cost < lethal.cost || (cost === lethal.cost && power < lethal.power)) {
      lethal = { choice: { action: a.action, skillId: def.id, why: `斩杀：${def.name} 可击溃 ${target.name}` }, cost, power };
    }
  }
  if (lethal) return lethal.choice;

  // 2) 濒死换将：活跃位快撑不住了，且候补明显更完整
  const swap = legal.find((a) => a.action === 'swap');
  if (swap && ratioBp(actor) < SWAP_THRESHOLD_BP && swap.targetSlots.length > 0) {
    const bench = benchOf(state, actor.side);
    const best = bench[0];
    if (best && best.troops > actor.troops * 1.5) {
      return { action: 'swap', swapSlot: best.slot, why: `换将：${actor.name} 仅剩 ${ratioBp(actor) / 100}% 兵力` };
    }
  }

  // 3) 治疗：有友军掉到 70% 以下，且这招是治疗
  for (const a of skillsLegal) {
    const def = a.skillId ? skillOf(state, actor, a.skillId) : undefined;
    if (!def || def.kind !== 'heal') continue;
    const wounded = state.units.filter(
      (u) => u.side === actor.side && u.alive && ratioBp(u) < HEAL_THRESHOLD_BP,
    );
    if (wounded.length > 0) {
      return { action: a.action, skillId: def.id, why: `治疗：${wounded.length} 名友军兵力不足` };
    }
  }

  // 4) 主动技：威力最高的那一发（同威力取士气低的）
  let best: { choice: ActionChoice; power: number; cost: number } | null = null;
  for (const a of skillsLegal) {
    const def = a.skillId ? skillOf(state, actor, a.skillId) : undefined;
    if (!def) continue;
    if (def.kind !== 'physical' && def.kind !== 'strategic') continue;
    const cost = def.moraleCost;
    const power = def.power * Math.max(1, Math.floor(def.hits ?? 1));
    if (!best || power > best.power || (power === best.power && cost < best.cost)) {
      best = { choice: { action: a.action, skillId: def.id, why: `输出：${def.name} 是最强可用技能` }, power, cost };
    }
  }
  if (best) return best.choice;

  // 5) 普攻：永远有，且回 1 点士气
  if (legal.some((a) => a.action === 'attack')) {
    return { action: 'attack', why: '普攻：无可用技能，顺手攒士气' };
  }

  // 6) 防御：连普攻都没目标时（例如全场只剩自己），守住而不是空转
  return { action: 'defend', why: '防御：无合法攻击目标' };
}

/** 把决策包成一条可直接提交的指令 */
export function autoCommand(state: BattleState, commandId: string): BattleCommand | null {
  const choice = chooseAction(state);
  if (!choice) return null;
  const actor = nextActor(state);
  if (!actor) return null;
  return {
    commandId,
    expectedVersion: state.version,
    actorSlot: actor.slot,
    action: choice.action,
    skillId: choice.skillId,
    swapSlot: choice.swapSlot,
  };
}

export interface AutoPlayResult {
  state: BattleState;
  steps: number;
  /** 整场的决策理由，按顺序，给回放解说用 */
  decisions: string[];
  /** 实际提交过的指令序列（可直接喂给 replay 复算，AC-011） */
  commands: BattleCommand[];
}

/**
 * 自动打完一场。`maxSteps` 是防死循环的护栏，不是业务规则——
 * 正常一场 6v6 约 300–400 步，给 2000 足够。
 */
export function playToEnd(state: BattleState, maxSteps = 2000): AutoPlayResult {
  let current = state;
  const decisions: string[] = [];
  const commands: BattleCommand[] = [];
  let steps = 0;

  while (current.status === 'active' && steps < maxSteps) {
    const choice = chooseAction(current);
    if (!choice) break;
    const cmd = autoCommand(current, `auto-${steps}`);
    if (!cmd) break;
    const res = step(current, cmd);
    if (!res.ok) break;
    decisions.push(choice.why);
    commands.push(cmd);
    current = res.state;
    steps += 1;
  }

  return { state: current, steps, decisions, commands };
}
