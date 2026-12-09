/**
 * 配置 → 战斗快照（T-28）
 *
 * 这是「配置驱动的世界」与「零引擎的战斗核心」之间唯一的转接层，
 * 所以它必须是**纯函数**：同样的配置 + 同样的养成数据，产出同一个 CombatantInit。
 * 一旦这里掺了 IO 或时间戳，回放就对不上（AC-011）。
 *
 * 三处摊平，都因为 battle-core 不解析配置的 effects 树：
 *   1. damage/heal 节点 → SkillDef.power（取第一个，多段用 hits 表达）
 *   2. status 节点 → SkillDef.status（一份技能只支持一个状态）
 *   3. 势力加成 → stats.troops 直接放大
 *
 * 第 3 条尤其要留意：**兵力加成只乘一次**。如果这里乘进 troops、又把
 * factionTroopBp 传给伤害公式当加成，同一个 +8% 就会被算两遍——
 * 正是 ADR-027 反对的那种「堆加成」错误。
 */

import type { Arm, Faction } from '@sanguo/contracts';
import type { ConfigStore } from '@sanguo/config-schema';
import type { HeroTemplate } from '@sanguo/config-schema';
import type { Skill, StatusDef } from '@sanguo/config-schema';
import type { CombatantInit, SkillDef } from '@sanguo/battle-core';
import { BASIC_ATTACK } from '@sanguo/battle-core';

import { computeEffectiveStats, type EffectiveStats } from '../hero/hero.service';

/** 配置里的技能 → 战斗核心的技能定义 */
export function toSkillDef(skill: Skill): SkillDef {
  // buff 类技能（如赵云「龙胆」回士气）没有数值节点，power 记 0：
  // 它的效果由状态节点承担，不参与伤害计算
  let power = 0;
  let hits = 1;
  let statusRef: SkillDef['status'];

  for (const e of skill.effects) {
    if (e.type === 'damage') {
      power = e.power;
      hits = e.hits;
    } else if (e.type === 'heal') {
      if (power === 0) power = e.power;
    } else if (e.type === 'status') {
      // 一份技能只取第一个状态节点：现有 14 个技能没有一个需要两个
      if (!statusRef) {
        statusRef = {
          id: e.statusId,
          chanceBp: e.chance,
          duration: e.duration,
          stacks: e.stacks,
        };
      }
    }
  }

  return {
    id: skill.id,
    name: skill.name,
    kind: skill.kind,
    target: skill.target,
    moraleCost: skill.moraleCost,
    maxUses: skill.maxUses,
    cooldown: skill.cooldown,
    power,
    ...(hits > 1 ? { hits } : {}),
    ...(statusRef ? { status: statusRef } : {}),
  };
}

/**
 * 收集这批技能实际会施加的状态定义。
 *
 * 不把 statuses.json 全塞进快照：快照会写进 battle_session.init_snapshot，
 * 每场都带一份用不到的状态既撑大行，也让「这份快照到底用了哪些状态」变得不可读。
 */
export function collectStatusDefs(config: ConfigStore, skills: Skill[]): Record<string, StatusDef> {
  const ids = new Set<string>();
  for (const s of skills) {
    for (const e of s.effects) {
      if (e.type === 'status') ids.add(e.statusId);
    }
  }
  const out: Record<string, StatusDef> = {};
  for (const id of ids) out[id] = config.status(id);
  return out;
}

export interface CombatantSpec {
  instanceId: string;
  template: HeroTemplate;
  level: number;
  star: number;
  awaken: number;
  /** 该武将的出阵兵种（当前等于模板主兵种；换兵种是个后续开关） */
  arm?: Arm;
  name?: string;
}

/**
 * 单个参战单位。
 *
 * @param factionTroopBp 全队共享的阵营兵力加成（3 人 800 / 5 人 1500）
 * @param skills        该单位技能 id → SkillDef 的映射（含普攻）
 */
export function toCombatant(spec: CombatantSpec, factionTroopBp: number, skills: Record<string, SkillDef>): CombatantInit {
  const arm = spec.arm ?? spec.template.arm;
  const eff = computeEffectiveStats(spec.template, spec.level, spec.star, spec.awaken, arm);
  const stats: EffectiveStats = {
    ...eff,
    // 兵力加成在这里落地一次，不留到伤害公式里再乘一遍
    troops: Math.max(1, Math.floor((eff.troops * (10000 + factionTroopBp)) / 10000)),
  };

  return {
    instanceId: spec.instanceId,
    templateId: spec.template.id,
    name: spec.name ?? spec.template.name,
    arm,
    faction: spec.template.faction as Faction,
    level: spec.level,
    stats,
    skillIds: [spec.template.skillIds[0]!, spec.template.skillIds[1]!, spec.template.skillIds[2]!],
    // 势力加成已在 stats.troops 里生效，这里传 0 避免二次加成
    factionTroopBp: 0,
    factionActionBarBp: 0,
    skills,
  };
}

/** 把某武将模板的技能 id 全部摊平成 SkillDef 映射，并补上内建普攻 */
export function skillsOf(config: ConfigStore, template: HeroTemplate): Record<string, SkillDef> {
  const out: Record<string, SkillDef> = { [BASIC_ATTACK.id]: BASIC_ATTACK };
  for (const id of template.skillIds) {
    // 配置里的 atk_basic 由核心内建版本覆盖：普攻是规则不是内容
    if (id === 'atk_basic') continue;
    out[id] = toSkillDef(config.skill(id));
  }
  return out;
}

/** 该模板用到的全部 Skill 对象（用于收集状态定义） */
export function skillRowsOf(config: ConfigStore, template: HeroTemplate): Skill[] {
  return template.skillIds.filter((id) => id !== 'atk_basic').map((id) => config.skill(id));
}

/** 六个兵种。矩阵必须全格覆盖——少一格就是一次 undefined 相乘 */
const ARMS: Arm[] = ['spear', 'cavalry', 'bow', 'strategy', 'siege', 'exotic'];

/**
 * 从配置构造 6×6 克制矩阵。
 * 不写死 36 格（HR-05）：配置改了克制关系，这里自然跟着变。
 */
export function buildCounterMatrix(config: ConfigStore): Record<Arm, Record<Arm, number>> {
  const out = {} as Record<Arm, Record<Arm, number>>;
  for (const a of ARMS) {
    out[a] = {} as Record<Arm, number>;
    for (const b of ARMS) out[a][b] = config.counterOf(a, b);
  }
  return out;
}
