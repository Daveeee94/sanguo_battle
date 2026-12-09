/**
 * 合法动作表与目标解析（T-24 前半）
 *
 * 一个前提：**目标由服务端解析，不由客户端挑**。
 * 客户端可以传 `targetSlots` 用来核对，但只要与解析结果不一致就整条指令拒绝，
 * 不允许「AoE 只挑一个软柿子打」这种局部生效。这样两端算出来的战斗才可能逐位一致
 * （NFR-003 双端对拍 1000 场的前提）。
 *
 * 作用域口径来自 ADR-025：
 *   - 活跃位  = 对方 activeSlot 上那个活着的人
 *   - 后排    = 对方候补队首（条上最靠前的候补）
 *   - 相邻    = 条上紧邻的条目（按同一比较器取前后两个，再按敌我筛）
 *   - 全体    = 含候补的全员
 */

import { activeUnitOf, barOrder, benchOf, initOf, nextActor } from './init';
import { BASIC_ATTACK } from './rules';
import { taunterOf } from './status';
import type {
  BattleCommand,
  BattleState,
  IllegalReason,
  LegalAction,
  Side,
  SkillDef,
  UnitState,
} from './types';

export interface TargetRef {
  side: Side;
  slot: number;
}

export function foeOf(side: Side): Side {
  return side === 'ally' ? 'enemy' : 'ally';
}

/** 友好类技能（治疗/增益）的「相邻」指向自己人，其余指向敌对 */
export function isFriendly(def: SkillDef): boolean {
  return def.kind === 'heal' || def.kind === 'buff';
}

/**
 * 技能打到哪一侧。
 *
 * 这里**不看 kind 看 target**：`zhangfei_a`（当阳桥喝）是 kind=buff 但 target=all_enemy，
 * 若按 kind 判友好会把嘲讽甩到自己人身上。scope 才是方向，kind 只是效果类型。
 * 只有 `adjacent` 的方向无法从 scope 看出（孙尚香是友军相邻，伤害技是敌军相邻），才回退看 kind。
 */
export function targetSideOf(def: SkillDef, actorSide: Side): Side {
  switch (def.target) {
    case 'self':
    case 'all_ally':
      return actorSide;
    case 'active':
    case 'back_row':
    case 'all_enemy':
      return foeOf(actorSide);
    case 'adjacent':
      return isFriendly(def) ? actorSide : foeOf(actorSide);
    default:
      return foeOf(actorSide);
  }
}

/** 按作用域解析目标。返回空数组表示「无可打之人」，调用方应判为 no_target */
export function resolveTargets(state: BattleState, actor: UnitState, def: SkillDef): TargetRef[] {
  const want = targetSideOf(def, actor.side);
  const out = targetsOfScope(state, actor, def, want);

  // 嘲讽：被拉住的人这一下只能打在拉他的人身上（改目标，不改范围与威力）
  if (want !== actor.side) {
    const taunter = taunterOf(state, actor);
    if (taunter) return [{ side: taunter.side, slot: taunter.slot }];
  }
  return out;
}

function targetsOfScope(
  state: BattleState,
  actor: UnitState,
  def: SkillDef,
  want: Side,
): TargetRef[] {
  switch (def.target) {
    case 'self':
      return [{ side: actor.side, slot: actor.slot }];

    case 'active': {
      const t = activeUnitOf(state, want);
      return t ? [{ side: want, slot: t.slot }] : [];
    }

    case 'back_row': {
      const t = benchOf(state, want)[0];
      return t ? [{ side: want, slot: t.slot }] : [];
    }

    case 'adjacent': {
      const order = barOrder(state);
      const i = order.findIndex((u) => u.side === actor.side && u.slot === actor.slot);
      if (i < 0) return [];
      return [order[i - 1], order[i + 1]]
        .filter((u): u is UnitState => Boolean(u) && u!.side === want)
        .map((u) => ({ side: want, slot: u.slot }));
    }

    case 'all_enemy':
    case 'all_ally':
      return state.units
        .filter((u) => u.alive && u.side === want)
        .sort((a, b) => a.slot - b.slot)
        .map((u) => ({ side: want, slot: u.slot }));

    default:
      return [];
  }
}

/** 该单位本回合可选的技能（含觉醒），不含普攻与被动 */
export function castableSkills(state: BattleState, unit: UnitState): { def: SkillDef; awaken: boolean }[] {
  const init = initOf(state, unit);
  const out: { def: SkillDef; awaken: boolean }[] = [];

  for (const id of init.skillIds) {
    const def = init.skills[id];
    // moraleCost = 0 的是普攻或被动，不出现在技能栏（普攻走 attack 指令）
    if (def && def.moraleCost > 0 && !out.some((o) => o.def.id === id)) {
      out.push({ def, awaken: false });
    }
  }
  if (init.awakenSkillId) {
    const aw = init.skills[init.awakenSkillId];
    if (aw && !out.some((o) => o.def.id === aw.id)) out.push({ def: aw, awaken: true });
  }
  return out;
}

/** 剩余次数；maxUses = 0 表示不限 */
export function usesLeftOf(unit: UnitState, def: SkillDef): number {
  if (def.maxUses === 0) return Number.POSITIVE_INFINITY;
  return unit.skillUsesLeft[def.id] ?? 0;
}

/** 剩余冷却回合数；0 表示现在可用（ADR-031） */
export function cooldownOf(unit: UnitState, def: SkillDef): number {
  return Math.max(0, unit.skillCooldown[def.id] ?? 0);
}

function skillIllegalReason(state: BattleState, unit: UnitState, def: SkillDef): IllegalReason | null {
  if (usesLeftOf(unit, def) <= 0) return 'skill_exhausted';
  if (cooldownOf(unit, def) > 0) return 'skill_cooling';
  if (unit.morale < def.moraleCost) return 'morale_insufficient';
  if (resolveTargets(state, unit, def).length === 0) return 'no_target';
  return null;
}

/**
 * 列出该槽位当前可做的全部动作（含不合法项与理由）。
 *
 * 不是行动方时返回空数组——「现在轮到谁」是引擎的决定，不是客户端能问的。
 */
export function listLegalActions(state: BattleState, actorSlot: number): LegalAction[] {
  if (state.status !== 'active') return [];
  const actor = nextActor(state);
  if (!actor || actor.slot !== actorSlot) return [];

  const actions: LegalAction[] = [];

  const basicTargets = resolveTargets(state, actor, BASIC_ATTACK);
  actions.push({
    action: 'attack',
    moraleCost: BASIC_ATTACK.moraleCost,
    targetSlots: basicTargets.map((t) => t.slot),
    legal: basicTargets.length > 0,
    reason: basicTargets.length > 0 ? undefined : 'no_target',
  });

  for (const { def, awaken } of castableSkills(state, actor)) {
    const reason = skillIllegalReason(state, actor, def);
    actions.push({
      action: awaken ? 'awaken' : 'skill',
      skillId: def.id,
      moraleCost: def.moraleCost,
      cooldown: cooldownOf(actor, def),
      targetSlots: resolveTargets(state, actor, def).map((t) => t.slot),
      legal: reason === null,
      reason: reason ?? undefined,
    });
  }

  actions.push({ action: 'defend', moraleCost: 0, targetSlots: [actor.slot], legal: true });

  const bench = benchOf(state, actor.side);
  actions.push({
    action: 'swap',
    moraleCost: 0,
    targetSlots: bench.map((u) => u.slot),
    legal: bench.length > 0,
    reason: bench.length > 0 ? undefined : 'swap_unavailable',
  });

  return actions;
}

/** 校验一条指令；返回 null 表示合法 */
export function validateCommand(state: BattleState, cmd: BattleCommand): IllegalReason | null {
  if (state.status !== 'active') return 'battle_over';
  if (cmd.expectedVersion !== state.version) return 'version_mismatch';

  const actor = nextActor(state);
  if (!actor) return 'not_your_turn';
  // actorSlot 只带槽号，本方由「现在轮到谁」隐含——契约如此（docs/05 §3.3）
  if (actor.slot !== cmd.actorSlot) return 'not_your_turn';

  switch (cmd.action) {
    case 'attack':
      return resolveTargets(state, actor, BASIC_ATTACK).length > 0 ? null : 'no_target';

    case 'defend':
      return null;

    case 'swap': {
      if (cmd.swapSlot === undefined) return 'swap_unavailable';
      if (cmd.swapSlot === actor.slot) return 'swap_self';
      const target = state.units.find(
        (u) => u.side === actor.side && u.slot === cmd.swapSlot && u.alive && u.slot !== state.activeSlot[actor.side],
      );
      return target ? null : 'swap_unavailable';
    }

    case 'skill':
    case 'awaken': {
      if (!cmd.skillId) return 'skill_not_owned';
      const owned = castableSkills(state, actor).find((s) => s.def.id === cmd.skillId);
      if (!owned) return 'skill_not_owned';
      if (cmd.action === 'awaken' && !owned.awaken) return 'skill_not_owned';
      if (cmd.action === 'skill' && owned.awaken) return 'skill_not_owned';

      const reason = skillIllegalReason(state, actor, owned.def);
      if (reason) return reason;

      if (cmd.targetSlots) {
        const want = resolveTargets(state, actor, owned.def)
          .map((t) => t.slot)
          .sort((a, b) => a - b);
        const got = [...cmd.targetSlots].sort((a, b) => a - b);
        if (want.length !== got.length || want.some((v, i) => v !== got[i])) return 'bad_target';
      }
      return null;
    }

    default:
      return 'skill_not_owned';
  }
}
