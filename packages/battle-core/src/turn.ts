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

import { absorbByShield, applyShield, computeDamage, computeHeal } from './formula';
import { activeUnitOf, initOf, nextActor, refillActive, troopRatio } from './init';
import { resolveTargets, validateCommand } from './legal';
import { DeterministicRng } from './rng';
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
      damageTakenDownBp: target.damageTakenDownBp,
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

/** 换回合：士气 +1、重置行动标记、检查 30 回合上限（AC-007） */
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
  state.round += 1;
  for (const u of state.units) u.actedThisRound = false;

  push('round_end', { value: finished });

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
    const gain = Math.floor((actor.maxTroops * rules.defendShieldBp) / 10000);
    actor.shield = applyShield(actor.shield, gain);
    push('defend', { side: actor.side, sourceSlot: actor.slot, targetSlot: actor.slot, value: actor.shield });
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
      // kind = buff：状态施加归 T-25（status.ts），此处只走士气/次数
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

  return { ok: true, state: next, events };
}
