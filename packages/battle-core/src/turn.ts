/**
 * 回合循环（T-24 后半）
 *
 * 一条指令走完这段路：
 *   校验 → 扣士气/次数 → 解析目标 → 伤害或治疗 → 护盾抵扣 → 判死
 *   → 补位 → 判负 → 若本回合人人动过则换回合 → 满 30 回合按兵力占比判胜
 *
 * 三条不许动的顺序：
 *   1. 护盾在伤害之前抵扣（否则护盾是纯展示）
 *   2. 判死在补位之前（否则会补上一个即将死的人）
 *   3. 判负在换回合之前（否则最后一击会被回合结束覆盖）
 *
 * 全程不读 Date.now / Math.random：随机只来自 `DeterministicRng(seed, cursor)`（HR-02/HR-04）。
 */

import { absorbByShield, combineDownBp, computeDamage, computeHeal } from './formula';
import { activeUnitOf, initOf, nextActor, refillActive, troopRatio } from './init';
import { resolveTargets, validateCommand } from './legal';
import { DeterministicRng } from './rng';
import { applyStatus, isStunned, tickStatuses } from './status';
import { BASIC_ATTACK, BLEED_HEAL_EFFICIENCY_BP, resolveRules } from './rules';
import type {
  BattleCommand,
  BattleEvent,
  BattlePhase,
  BattleState,
  RuleSet,
  SkillDef,
  StepOutcome,
  UnitState,
} from './types';

type Push = (phase: BattlePhase, extra?: Omit<BattleEvent, 'seq' | 'phase'>) => void;

export function cloneState(state: BattleState): BattleState {
  return {
    ...state,
    activeSlot: { ...state.activeSlot },
    units: state.units.map((u) => ({
      ...u,
      skillUsesLeft: { ...u.skillUsesLeft },
      skillCooldown: { ...u.skillCooldown },
      statuses: u.statuses.map((s) => ({ ...s })),
    })),
  };
}

/** 防御/治疗效率：流血状态下治疗减半（D03 裁决） */
function healEfficiencyBp(unit: UnitState): number {
  return unit.statuses.some((s) => s.id === 'bleed') ? BLEED_HEAL_EFFICIENCY_BP : 10000;
}

/**
 * 结算一次伤害：浮动与暴击各自消耗一次随机数。
 * 多段技能（hits > 1）每段独立掷，不允许「一段暴击全段暴击」。
 */
function dealDamage(
  state: BattleState,
  actor: UnitState,
  target: UnitState,
  def: SkillDef,
  rng: DeterministicRng,
  rules: RuleSet,
  push: Push,
): number {
  const atk = initOf(state, actor);
  const def0 = initOf(state, target);
  const hits = Math.max(1, Math.floor(def.hits ?? 1));
  let lost = 0;

  for (let h = 0; h < hits; h++) {
    const crit = rng.chanceBp(rules.critRateBp);
    // 防御姿态与状态减伤**乘算**合并（ADR-027/029）：加算会推出无敌坦克
    const downList = [
      target.damageTakenDownBp,
      ...(target.defending ? [rules.defendDamageDownBp] : []),
    ].filter((v) => v > 0);
    const amount = computeDamage({
      attacker: { force: atk.stats.force, intellect: atk.stats.intellect },
      defender: { command: def0.stats.command, intellect: def0.stats.intellect },
      skill: { kind: def.kind, power: def.power },
      attackerArm: actor.arm,
      defenderArm: target.arm,
      counterMatrix: state.init.counterMatrix,
      // 快照属性已含适性（服务端算好传入），这里不再乘第二遍
      aptitudeBp: 10000,
      critBp: crit ? rules.critMultiplierBp : 10000,
      varianceBp: rng.nextInt(rules.varianceMinBp, rules.varianceMaxBp),
      damageTakenDownBp: combineDownBp(downList),
      damageTakenUpBp: target.damageTakenUpBp,
      rules,
    });

    if (crit) push('crit', { side: target.side, sourceSlot: actor.slot, targetSlot: target.slot });

    const afterShield = absorbByShield(amount, target.shield);
    const absorbed = amount - afterShield.damage;
    target.shield = afterShield.shield;
    if (absorbed > 0) {
      push('shield_absorb', { side: target.side, sourceSlot: actor.slot, targetSlot: target.slot, value: absorbed });
    }

    const real = Math.min(target.troops, afterShield.damage);
    target.troops -= real;
    lost += real;
    push('damage', { side: target.side, sourceSlot: actor.slot, targetSlot: target.slot, value: real });
  }

  return lost;
}

/** 判死 + 补位 + 判负。返回 true 表示战斗已结束 */
function resolveDeaths(state: BattleState, push: Push): boolean {
  for (const u of state.units) {
    if (u.alive && u.troops <= 0) {
      u.troops = 0;
      u.alive = false;
      u.shield = 0;
      u.statuses = [];
      push('death', { side: u.side, sourceSlot: u.slot, text: `${u.name} 部曲溃散` });
    }
  }

  // 活跃位阵亡 → 该方下一次行动前必须补位（AC-008），补位不消耗行动
  for (const side of ['ally', 'enemy'] as const) {
    if (activeUnitOf(state, side)) continue;
    const slot = refillActive(state, side);
    if (slot !== null) {
      const who = state.units.find((u) => u.side === side && u.slot === slot)!;
      push('refill', { side, sourceSlot: slot, text: `${who.name} 顶上活跃位` });
    }
  }

  const allyAlive = state.units.some((u) => u.side === 'ally' && u.alive);
  const enemyAlive = state.units.some((u) => u.side === 'enemy' && u.alive);
  if (allyAlive && enemyAlive) return false;

  state.status = 'result_pending';
  state.winner = !allyAlive && !enemyAlive ? 'draw' : allyAlive ? 'ally' : 'enemy';
  push('battle_end', { text: state.winner === 'draw' ? '两败俱伤' : state.winner === 'ally' ? '我军得胜' : '我军败退' });
  return true;
}

/** 换回合：士气 +1 → 状态结算 → 重置行动标记 → 检查 30 回合上限（ADR-026 / AC-007） */
function advanceRound(state: BattleState, push: Push, rules: RuleSet): void {
  for (const u of state.units) {
    if (!u.alive) continue;
    const before = u.morale;
    u.morale = Math.min(rules.moraleMax, u.morale + rules.moralePerRound);
    if (u.morale !== before) {
      push('morale_change', { side: u.side, sourceSlot: u.slot, value: u.morale - before });
    }
  }

  const finished = state.round;
  push('round_end', { value: finished });

  // DoT 与状态过期在回合末结算，顺序由 rules.statusOrder 固定
  tickStatuses(state, rules, push);
  if (resolveDeaths(state, push)) return;

  state.round += 1;
  for (const u of state.units) {
    u.actedThisRound = false;
    u.defending = false; // 防御只持续本回合（ADR-029）
    // 冷却递减：本回合末就减掉 1，所以 N=3 是「第 4 回合起可用」
    for (const id of Object.keys(u.skillCooldown)) {
      u.skillCooldown[id] = Math.max(0, (u.skillCooldown[id] ?? 0) - 1);
    }
  }

  if (state.round > rules.maxRound) {
    const ally = troopRatio(state, 'ally');
    const enemy = troopRatio(state, 'enemy');
    state.status = 'result_pending';
    state.winner = ally === enemy ? 'draw' : ally > enemy ? 'ally' : 'enemy';
    push('battle_end', {
      value: state.winner === 'draw' ? 0 : state.winner === 'ally' ? ally - enemy : enemy - ally,
      text:
        state.winner === 'draw'
          ? `三十回合未分胜负：${ally / 100}% 对 ${enemy / 100}%，判和`
          : `三十回合战罢：我军存兵 ${ally / 100}%，敌军存兵 ${enemy / 100}%`,
    });
    return;
  }

  push('round_start', { value: state.round });
}

/**
 * 震慑跳过：被震慑的单位轮到时直接失去行动（T-25）。
 *
 * 为什么放在 step 末尾而不是开头：客户端拿到的一定是「能行动」的状态，
 * 不会出现「提交完指令 → 返回说现在轮到你 → 但你动不了 → 再提交」的死循环。
 */
function settleStunned(state: BattleState, push: Push, rules: RuleSet): void {
  let guard = 0;
  while (state.status === 'active' && guard++ < 64) {
    const actor = nextActor(state);
    if (!actor || !isStunned(actor)) return;
    actor.actedThisRound = true;
    push('stun_skip', { side: actor.side, sourceSlot: actor.slot, text: `${actor.name} 被震慑，无法行动` });
    if (nextActor(state) === null) advanceRound(state, push, rules);
  }
}

export function step(state: BattleState, cmd: BattleCommand): StepOutcome {
  const reason = validateCommand(state, cmd);
  if (reason) return { ok: false, reason };

  const rules = resolveRules(state.init.rules);
  const next = cloneState(state);
  const rng = new DeterministicRng(next.init.seed, next.rngCursor);
  const events: BattleEvent[] = [];
  const push: Push = (phase, extra) => {
    next.eventSeq += 1;
    events.push({ seq: next.eventSeq, phase, ...(extra ?? {}) });
  };

  const actor = nextActor(next)!;
  const init = initOf(next, actor);

  // 该回合的行动标记先落，保证「同一人不会在一回合里动两次」不依赖后续分支
  actor.actedThisRound = true;

  if (cmd.action === 'swap') {
    const incoming = next.units.find(
      (u) => u.side === actor.side && u.slot === cmd.swapSlot && u.alive,
    )!;
    // D01–D03 裁决原文：换将消耗本方行动，被换上者带自身条位插入，**本回合不再行动**
    incoming.actedThisRound = true;
    next.activeSlot[actor.side] = incoming.slot;
    push('swap', {
      side: actor.side,
      sourceSlot: actor.slot,
      targetSlot: incoming.slot,
      text: `${actor.name} 退，${incoming.name} 上`,
    });
  } else if (cmd.action === 'defend') {
    // ADR-029：防御 = 本回合受到伤害 -30%，不做护盾。
    // 减伤在 dealDamage 里与其它同类减伤**乘算**，不在这里改 damageTakenDownBp 字段，
    // 否则会和状态叠加算出两套口径。
    actor.defending = true;
    push('defend', { side: actor.side, sourceSlot: actor.slot, targetSlot: actor.slot, value: rules.defendDamageDownBp });
  } else {
    const def =
      cmd.action === 'attack'
        ? BASIC_ATTACK
        : init.skills[cmd.skillId as string]!;

    if (def.moraleCost > 0) {
      actor.morale -= def.moraleCost;
      push('morale_change', { side: actor.side, sourceSlot: actor.slot, value: -def.moraleCost });
    }
    if (def.maxUses > 0) {
      actor.skillUsesLeft[def.id] = Math.max(0, (actor.skillUsesLeft[def.id] ?? 0) - 1);
    }
    // 冷却从施放当回合末开始计（ADR-031）
    if ((def.cooldown ?? 0) > 0) {
      actor.skillCooldown[def.id] = Math.floor(def.cooldown!);
    }

    push(cmd.action === 'attack' ? 'attack' : 'skill_use', {
      side: actor.side,
      sourceSlot: actor.slot,
      text: cmd.action === 'attack' ? `${actor.name} 挥军而击` : `${actor.name} 施【${def.name}】`,
    });

    for (const t of resolveTargets(next, actor, def)) {
      const target = next.units.find((u) => u.side === t.side && u.slot === t.slot && u.alive);
      if (!target) continue;

      if (def.kind === 'heal') {
        const amount = computeHeal(actor.maxTroops, def.power, healEfficiencyBp(target));
        const real = Math.min(amount, actor.maxTroops - target.troops);
        target.troops += real;
        push('heal', { side: target.side, sourceSlot: actor.slot, targetSlot: target.slot, value: real });
      } else if (def.kind === 'physical' || def.kind === 'strategic') {
        dealDamage(next, actor, target, def, rng, rules, push);
      }

      // 状态施加：命中率由 status.ts 掷（PRD 不设必中），掷骰消耗同一个 rng 游标
      if (def.status) applyStatus(next, actor, target, def.status, rng, push);
    }

    if (cmd.action === 'attack') {
      const before = actor.morale;
      actor.morale = Math.min(rules.moraleMax, actor.morale + rules.basicAttackMorale);
      if (actor.morale !== before) {
        push('morale_change', { side: actor.side, sourceSlot: actor.slot, value: actor.morale - before });
      }
    }
  }

  next.version += 1;
  next.rngCursor = rng.cursor;

  if (!resolveDeaths(next, push) && nextActor(next) === null) {
    advanceRound(next, push, rules);
  }
  settleStunned(next, push, rules);

  return { ok: true, state: next, events };
}
