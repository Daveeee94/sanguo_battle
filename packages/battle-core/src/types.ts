/**
 * 战斗核心类型（T-20，docs/04 §4.1 契约）
 *
 * 铁律：本文件与整个 battle-core 不得出现 cc / node:* / Date.now / Math.random（HR-02）。
 * 时间与随机一律由调用方显式传入。
 */

export type Side = 'ally' | 'enemy';

export type Arm = 'spear' | 'cavalry' | 'bow' | 'strategy' | 'siege' | 'exotic';

export type BattleStatus = 'active' | 'result_pending' | 'settled' | 'expired';

export type BattleAction = 'attack' | 'skill' | 'awaken' | 'defend' | 'swap';

/** 初始化快照：开战瞬间固定，回放与对拍的唯一依据（04 §4.1） */
export interface BattleInit {
  battleId: string;
  rulesVersion: string;
  /** 战斗核心构建号，同构复算的前提 */
  coreBuild: string;
  /** 服务端随机种子，永不下发客户端（HR-04） */
  seed: string;
  mode: 'story' | 'elite' | 'arena' | 'guide';
  ally: CombatantInit[];
  enemy: CombatantInit[];
  /** 克制矩阵由配置注入，核心不写死 36 格 */
  counterMatrix: Record<Arm, Record<Arm, number>>;
  /** 规则常量覆盖（默认取 rules.ts） */
  rules?: Partial<RuleSet>;
}

export interface CombatantInit {
  /** 与 player_hero.id 或内置对手一致 */
  instanceId: string;
  templateId: string;
  name: string;
  arm: Arm;
  faction: string;
  level: number;
  /** 有效属性（已含适性/突破/觉醒），由服务端算好传入 */
  stats: {
    force: number;
    command: number;
    intellect: number;
    speed: number;
    troops: number;
  };
  skillIds: [string, string, string];
  awakenSkillId?: string;
  /** 技能威力与消耗来自配置 */
  skills: Record<string, SkillDef>;
  /** 阵营羁绊兵力加成万分比（3 人 800 / 5 人 1500） */
  factionTroopBp: number;
  /** 5 人同阵营的行动条加成万分比（500） */
  factionActionBarBp: number;
}

export interface SkillDef {
  id: string;
  name: string;
  kind: 'physical' | 'strategic' | 'heal' | 'buff';
  target: 'self' | 'active' | 'back_row' | 'adjacent' | 'all_enemy' | 'all_ally';
  moraleCost: number;
  maxUses: number;
  /** 威力万分比 */
  power: number;
  /** 命中率万分比（状态类） */
  chanceBp?: number;
}

/** 单个战斗单位的运行时状态 */
export interface UnitState {
  instanceId: string;
  side: Side;
  slot: number;
  name: string;
  arm: Arm;
  /** 当前兵力 */
  troops: number;
  /** 初始兵力，用于 30 回合百分比判定 */
  maxTroops: number;
  alive: boolean;
  morale: number;
  /** 每个技能的剩余次数 */
  skillUsesLeft: Record<string, number>;
  shield: number;
  /** 减伤万分比（技能效果叠加，乘算前先线性相加后按乘算处理） */
  damageTakenDownBp: number;
  damageTakenUpBp: number;
  /** 行动条位置：值越小越先手（由身法换算） */
  actionValue: number;
}

export interface BattleState {
  battleId: string;
  round: number;
  /** 每次成功指令 +1，CAS 依据 */
  version: number;
  status: BattleStatus;
  /** 双方各自的活跃位槽号 */
  activeSlot: Record<Side, number>;
  units: UnitState[];
  /** 随机游标：已消耗的随机次数，重放时据此对齐 */
  rngCursor: number;
  /** 事件序号 */
  eventSeq: number;
  winner?: Side | 'draw';
}

export interface BattleCommand {
  commandId: string;
  expectedVersion: number;
  actorSlot: number;
  action: BattleAction;
  skillId?: string;
  targetSlots?: number[];
  swapSlot?: number;
}

export interface BattleEvent {
  seq: number;
  phase: string;
  sourceSlot?: number;
  targetSlot?: number;
  value?: number;
  text?: string;
}

export interface StepResult {
  state: BattleState;
  events: BattleEvent[];
}

/** 规则常量集合（可被 BattleInit.rules 覆盖，用于版本化与 A/B） */
export interface RuleSet {
  slotCount: number;
  maxRound: number;
  moraleMax: number;
  moralePerRound: number;
  basicAttackMorale: number;
  /** 暴击倍率万分比：15000 = 1.5 倍，**只乘一次**（ADR-027） */
  critMultiplierBp: number;
  /** 伤害下限，防无敌坦克（ADR-027） */
  damageFloor: number;
  /** 随机浮动区间万分比 */
  varianceMinBp: number;
  varianceMaxBp: number;
  /** 护盾策略：取最高，不叠加（ADR-026） */
  shieldMode: 'highest';
  /** 回合结束结算顺序，不可变（PRD） */
  statusOrder: readonly string[];
}
