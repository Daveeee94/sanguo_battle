/**
 * 配置加载器（纯函数层，服务端与客户端共用）
 *
 * 这里不碰 fs —— 读写由宿主负责（服务端读磁盘，客户端读 Bundle 资源）。
 * 一致性靠 contentVersion：战斗快照记录它，回放时按同版本重放。
 */

import type { Arm } from '@sanguo/contracts';

import type { Bond, CodexEntry, ContentBundle, Pool } from './content';
import type { HeroTemplate } from './hero';
import type { Skill, StatusDef } from './skill';
import type { Stage } from './stage';

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

export class ConfigStore {
  readonly version: string;
  private readonly heroes: Map<string, HeroTemplate>;
  private readonly skills: Map<string, Skill>;
  private readonly statuses: Map<string, StatusDef>;
  private readonly stages: Map<string, Stage>;
  private readonly bonds: Map<string, Bond>;
  private readonly pools: Map<string, Pool>;
  private readonly codex: Map<string, CodexEntry>;
  private readonly counter: ContentBundle['counterMatrix'];

  constructor(bundle: ContentBundle) {
    this.version = bundle.version;
    this.heroes = new Map(bundle.heroes.map((h) => [h.id, h]));
    this.skills = new Map(bundle.skills.map((s) => [s.id, s]));
    this.statuses = new Map(bundle.statuses.map((s) => [s.id, s]));
    this.stages = new Map(bundle.stages.map((s) => [s.id, s]));
    this.bonds = new Map(bundle.bonds.map((b) => [b.id, b]));
    this.pools = new Map(bundle.pools.map((p) => [p.id, p]));
    this.codex = new Map(bundle.codex.map((c) => [c.entryId, c]));
    this.counter = bundle.counterMatrix;
  }

  hero(id: string): HeroTemplate {
    const v = this.heroes.get(id);
    if (!v) throw new ConfigError(`武将不存在: ${id}（版本 ${this.version}）`);
    return v;
  }

  skill(id: string): Skill {
    const v = this.skills.get(id);
    if (!v) throw new ConfigError(`技能不存在: ${id}（版本 ${this.version}）`);
    return v;
  }

  status(id: string): StatusDef {
    const v = this.statuses.get(id);
    if (!v) throw new ConfigError(`状态不存在: ${id}（版本 ${this.version}）`);
    return v;
  }

  stage(id: string): Stage {
    const v = this.stages.get(id);
    if (!v) throw new ConfigError(`关卡不存在: ${id}（版本 ${this.version}）`);
    return v;
  }

  bond(id: string): Bond {
    const v = this.bonds.get(id);
    if (!v) throw new ConfigError(`羁绊不存在: ${id}（版本 ${this.version}）`);
    return v;
  }

  /** 全部武将模板，供意图识别与图鉴遍历 */
  allHeroes(): HeroTemplate[] {
    return [...this.heroes.values()];
  }

  /** 全部羁绊，供编队界面展示「进度未满」的组合 */
  allBonds(): Bond[] {
    return [...this.bonds.values()];
  }

  pool(id: string): Pool {
    const v = this.pools.get(id);
    if (!v) throw new ConfigError(`卡池不存在: ${id}（版本 ${this.version}）`);
    return v;
  }

  /** 全部图鉴条目，供检索与图鉴界面 */
  allCodex(): CodexEntry[] {
    return [...this.codex.values()];
  }

  codexEntry(entryId: string): CodexEntry {
    const v = this.codex.get(entryId);
    if (!v) throw new ConfigError(`图鉴条目不存在: ${entryId}`);
    return v;
  }

  /** 克制系数（ADR-027：六档，含 1.4） */
  counterOf(attacker: Arm, defender: Arm): number {
    return this.counter[attacker][defender];
  }

  /** 全部关卡，供地图遍历与解锁判定 */
  allStages(): Stage[] {
    return [...this.stages.values()];
  }

  /** 章节内全部关卡，按 order 升序 */
  stagesOfChapter(chapterId: string): Stage[] {
    return [...this.stages.values()]
      .filter((s) => s.chapterId === chapterId)
      .sort((a, b) => a.order - b.order);
  }

  get heroCount(): number {
    return this.heroes.size;
  }
}

export function createConfigStore(bundle: ContentBundle): ConfigStore {
  return new ConfigStore(bundle);
}
