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
  /**
   * 状态定义表（来自 content/statuses.json）。
   * 缺省时技能的状态节点被**静默跳过**——核心里宁可少一个效果，
   * 也不能因为缺配置就崩掉整场战斗。
   */
  statuses?: Record<string, StatusDef>;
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
  /**
   * 段数，默认 1。
   * 多段技能（赵云「七进七出」3 段）由服务端把配置的第一个 damage 节点
   * 摊平成「power × hits」，核心不解析 effects 树。
   */
  hits?: number;
  /**
   * 附带的状态施加（配置里第二个 status 节点的摊平结果）。
   * 一份技能只支持**一个**状态节点——Demo 的 14 个技能没有一个需要两个，
   * 真需要时再加数组，先不为不存在的需求付复杂度。
   */
  status?: StatusEffectRef;
  /**
   * 冷却回合数（ADR-031）。0 或省略表示无冷却。
   *
   * 口径：施放当回合末开始计，冷却 N 表示**第 N+1 回合起**可再用。
   * 例：第 1 回合放，N=3 → 第 1 回合末剩 2、第 2 回合末剩 1、第 3 回合末归零，
   * 第 4 回合可用。
   *
   * 为什么从「每场 N 次」改成冷却：30 回合的战斗里每场 2 次等于技能只占 6% 的行动，
   * 那不是战术选择，是一场两次的纪念品（实测数据见 docs/00 会话恢复卡）。
   */
  cooldown?: number;
}

/** 技能附带的状态：这里只放「施加强度」，数值口径在 StatusDef 里 */
export interface StatusEffectRef {
  id: string;
  /** 命中率万分比，PRD 规定不设必中（3000–9500） */
  chanceBp: number;
  duration: number;
  stacks: number;
}

/** 状态定义（来自 content/statuses.json，由服务端随快照注入） */
export interface StatusDef {
  id: string;
  name: string;
  kind: 'dot' | 'control' | 'buff' | 'debuff';
  duration: number;
  maxStacks: number;
  /** DoT 伤害基数口径 */
  dotBase?: 'caster_force' | 'target_max_troops' | 'target_current_troops';
  /** DoT 每回合扣除的万分比 */
  dotPct?: number;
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
  /** 每个技能的剩余冷却回合数（0 或缺失 = 可用，ADR-031） */
  skillCooldown: Record<string, number>;
  shield: number;
  /** 减伤万分比（技能效果叠加，乘算前先线性相加后按乘算处理） */
  damageTakenDownBp: number;
  damageTakenUpBp: number;
  /** 身法：行动条推进的步长依据 */
  speed: number;
  /** 行动条位置：值越小越先手（由身法换算） */
  actionValue: number;
  /** 状态列表：DoT / 护盾 / 控制（ADR-026：DoT 数值施加时快照） */
  statuses: ActiveStatus[];
  /** 本回合是否处于防御姿态：回合末清除（ADR-029） */
  defending: boolean;
  /** 本回合是否已行动（用于判定「回合」= 双方各行动一次） */
  actedThisRound: boolean;
}

export interface ActiveStatus {
  /** 对应 StatusDef.id：burn / poison / bleed / shield / stun / taunt */
  id: string;
  /** 剩余回合数，回合末递减，为 0 时移除 */
  remainingRounds: number;
  /** 层数（流血最多 3 层，ADR-026） */
  stacks: number;
  /** DoT 固定值：施加瞬间快照，施法者阵亡后照常结算 */
  dotPerRound?: number;
  /** 护盾值：取最高不叠加（ADR-026） */
  shield?: number;
  /** 施加者的位置，嘲讽要靠它找回「该打谁」 */
  casterSide?: Side;
  casterSlot?: number;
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
  /**
   * 开战快照：属性、技能、克制矩阵、规则覆盖。
   * 战斗状态的**唯一属性来源**——UnitState 只存会变的东西，
   * 不变的（武力/统率/技能定义/矩阵）一律回查快照，避免双份数据漂移。
   * ⚠️ 含 seed，对外序列化时必须走 DTO 白名单（HR-04）。
   */
  init: BattleInit;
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

/** 事件阶段：前端按此选动画，前后端共用同一串字面 */
export type BattlePhase =
  | 'battle_start'
  | 'round_start'
  | 'turn_start'
  | 'attack'
  | 'skill_use'
  | 'damage'
  | 'crit'
  | 'shield_gain'
  | 'shield_absorb'
  | 'heal'
  | 'morale_change'
  | 'status_apply'
  | 'status_expire'
  | 'dot'
  | 'stun_skip'
  | 'death'
  | 'refill'
  | 'swap'
  | 'defend'
  | 'round_end'
  | 'battle_end';

export interface BattleEvent {
  seq: number;
  phase: BattlePhase;
  /**
   * 槽号在双方之间是重号的（我方 0 号与敌方 0 号同时存在），
   * 所以事件必须带 side，否则前端把「刘备受伤」画到「曹操受伤」上。
   */
  side?: Side;
  sourceSlot?: number;
  targetSlot?: number;
  value?: number;
  text?: string;
}

export interface StepResult {
  state: BattleState;
  events: BattleEvent[];
}

/** 指令被拒的全部理由。字符串联合而非错误码数字，便于日志直接读（ADR-019） */
export type IllegalReason =
  | 'battle_over'
  | 'version_mismatch'
  | 'not_your_turn'
  | 'skill_not_owned'
  | 'skill_exhausted'
  | 'skill_cooling'
  | 'morale_insufficient'
  | 'no_target'
  | 'bad_target'
  | 'swap_unavailable'
  | 'swap_self';

/** listLegalActions 的一条候选 */
export interface LegalAction {
  action: BattleAction;
  skillId?: string;
  /** 需要消耗的士气，供前端置灰与提示 */
  moraleCost: number;
  /** 剩余冷却回合数，0 表示可用 */
  cooldown?: number;
  /** 该动作的合法目标槽位（已按技能作用域解析） */
  targetSlots: number[];
  legal: boolean;
  reason?: IllegalReason;
}

/** step 的结果：要么推进成功，要么被拒且状态不变 */
export type StepOutcome = ({ ok: true } & StepResult) | { ok: false; reason: IllegalReason };

/** 规则常量集合（可被 BattleInit.rules 覆盖，用于版本化与 A/B） */
export interface RuleSet {
  slotCount: number;
  maxRound: number;
  moraleMax: number;
  moralePerRound: number;
  basicAttackMorale: number;
  /** 暴击倍率万分比：15000 = 1.5 倍，**只乘一次**（ADR-027） */
  critMultiplierBp: number;
  /**
   * 普攻/技能的暴击率万分比（1000 = 10%）。
   * ⚠️ D12 未裁决：PRD 与 D01–D03 只规定了暴击**倍率**，没规定**触发率**。
   * 按 HR-06 先做成开关，默认值不代表定案，`docs/00 §7` 已登记。
   */
  critRateBp: number;
  /**
   * 防御指令：本回合受到伤害降低的万分比（ADR-029）。
   * 与其它减伤**乘算**，不与被防御本身叠加成加算。
   */
  defendDamageDownBp: number;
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
