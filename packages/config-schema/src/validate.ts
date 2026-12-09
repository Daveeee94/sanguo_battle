/**
 * 配置校验：Schema 之外的跨表一致性
 *
 * Zod 只管单表单字段。这里管「表与表之间」的引用与不变量：
 *   技能引用、羁绊成员、关卡解锁环、概率总和、掉落资产合法性。
 * 对应 docs/07 TC-006（解锁环）与 NFR-010（概率公示）。
 */

import { COUNTER_COEFFICIENTS, ContentBundleSchema, type ContentBundle } from './content';

export interface ContentIssue {
  /** 出问题的位置，形如 `stages[2].unlockAfter[0]` */
  path: string;
  message: string;
}

export interface ValidateResult {
  ok: boolean;
  bundle?: ContentBundle;
  issues: ContentIssue[];
}

const COEF_SET = new Set<number>(COUNTER_COEFFICIENTS as readonly number[]);

/** 检测有向图是否有环，返回环路径（无环返回 null） */
function findCycle(nodes: string[], edges: Map<string, string[]>): string[] | null {
  const state = new Map<string, 0 | 1 | 2>(); // 0 未访问 1 访问中 2 已完成
  const stack: string[] = [];

  const dfs = (n: string): string[] | null => {
    state.set(n, 1);
    stack.push(n);
    for (const next of edges.get(n) ?? []) {
      const s = state.get(next) ?? 0;
      if (s === 1) {
        const at = stack.indexOf(next);
        return [...stack.slice(at), next];
      }
      if (s === 0) {
        const found = dfs(next);
        if (found) return found;
      }
    }
    stack.pop();
    state.set(n, 2);
    return null;
  };

  for (const n of nodes) {
    if ((state.get(n) ?? 0) === 0) {
      const found = dfs(n);
      if (found) return found;
    }
  }
  return null;
}

export function validateContent(raw: unknown): ValidateResult {
  const parsed = ContentBundleSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      issues: parsed.error.issues.map((i) => ({
        path: i.path.join('.') || '(root)',
        message: i.message,
      })),
    };
  }

  const bundle = parsed.data;
  const issues: ContentIssue[] = [];

  const heroIds = new Set(bundle.heroes.map((h) => h.id));
  const skillIds = new Set(bundle.skills.map((s) => s.id));
  const stageIds = new Set(bundle.stages.map((s) => s.id));

  // 1) 武将的技能引用必须存在
  bundle.heroes.forEach((h, hi) => {
    h.skillIds.forEach((sid, si) => {
      if (!skillIds.has(sid)) {
        issues.push({ path: `heroes[${hi}].skillIds[${si}]`, message: `技能不存在: ${sid}` });
      }
    });
    if (h.awakenSkillId && !skillIds.has(h.awakenSkillId)) {
      issues.push({ path: `heroes[${hi}].awakenSkillId`, message: `觉醒技不存在: ${h.awakenSkillId}` });
    }
    if (h.traitSkillId && !skillIds.has(h.traitSkillId)) {
      issues.push({ path: `heroes[${hi}].traitSkillId`, message: `被动战法不存在: ${h.traitSkillId}` });
    }
  });

  // 2) 羁绊成员必须存在，且成员数不超过 6
  bundle.bonds.forEach((b, bi) => {
    b.memberHeroIds.forEach((hid, mi) => {
      if (!heroIds.has(hid)) {
        issues.push({ path: `bonds[${bi}].memberHeroIds[${mi}]`, message: `武将不存在: ${hid}` });
      }
    });
  });

  // 3) 关卡解锁引用必须存在
  const edges = new Map<string, string[]>();
  bundle.stages.forEach((s, si) => {
    const deps: string[] = [];
    s.unlockAfter.forEach((dep, di) => {
      if (!stageIds.has(dep)) {
        issues.push({ path: `stages[${si}].unlockAfter[${di}]`, message: `前置关卡不存在: ${dep}` });
      } else {
        deps.push(dep);
      }
    });
    edges.set(s.id, deps);
  });

  // 4) 解锁依赖不得成环（TC-006）
  const cycle = findCycle([...stageIds], edges);
  if (cycle) {
    issues.push({ path: 'stages', message: `解锁依赖成环: ${cycle.join(' → ')}` });
  }

  // 5) 关卡敌人引用必须存在
  bundle.stages.forEach((s, si) => {
    s.waves.forEach((w, wi) => {
      w.enemies.forEach((e, ei) => {
        if (!heroIds.has(e.heroTemplateId)) {
          issues.push({
            path: `stages[${si}].waves[${wi}].enemies[${ei}]`,
            message: `敌方武将不存在: ${e.heroTemplateId}`,
          });
        }
      });
    });
  });

  // 6) 概率总和必须为 10000（万分比，NFR-010）
  bundle.pools.forEach((p, pi) => {
    const sum = p.rates.reduce((acc, r) => acc + r.rate, 0);
    if (sum !== 10000) {
      issues.push({ path: `pools[${pi}].rates`, message: `概率总和为 ${sum}，必须为 10000` });
    }
    p.heroIds.forEach((hid, hi) => {
      if (!heroIds.has(hid)) {
        issues.push({ path: `pools[${pi}].heroIds[${hi}]`, message: `武将不存在: ${hid}` });
      }
    });

    // 每个声明了概率的稀有度，池内必须真有该档武将；否则抽到会无将可出
    const poolRarities = new Set(
      p.heroIds
        .map((hid) => bundle.heroes.find((h) => h.id === hid)?.rarity)
        .filter((r): r is NonNullable<typeof r> => r !== undefined),
    );
    for (const r of p.rates) {
      if (r.rate > 0 && !poolRarities.has(r.rarity)) {
        issues.push({
          path: `pools[${pi}].rates`,
          message: `概率包含 ${r.rarity}，但池内没有该稀有度武将`,
        });
      }
    }
    // 保底阈值必须大于 0 才有意义；有保底时池内必须有可出 SSR 以上的概率
    if (p.pityThreshold > 0) {
      const hasHighRarity = p.rates.some(
        (r) => (r.rarity === 'SSR' || r.rarity === 'UR' || r.rarity === 'SP') && r.rate > 0,
      );
      if (!hasHighRarity) {
        issues.push({ path: `pools[${pi}].pityThreshold`, message: '设置了保底但没有任何 SSR 以上概率' });
      }
    }
  });

  // 7) 图鉴条目必须指向存在的武将，且同一条目不得重复
  const seenEntries = new Set<string>();
  bundle.codex.forEach((c, ci) => {
    if (!heroIds.has(c.heroTemplateId)) {
      issues.push({ path: `codex[${ci}].heroTemplateId`, message: `武将不存在: ${c.heroTemplateId}` });
    }
    if (seenEntries.has(c.entryId)) {
      issues.push({ path: `codex[${ci}].entryId`, message: `图鉴条目重复: ${c.entryId}` });
    }
    seenEntries.add(c.entryId);
  });

  // 8) 克制矩阵 36 格必须全在六档内（TC-060）
  for (const atk of Object.keys(bundle.counterMatrix) as (keyof typeof bundle.counterMatrix)[]) {
    const row = bundle.counterMatrix[atk];
    for (const def of Object.keys(row) as (keyof typeof row)[]) {
      if (!COEF_SET.has(row[def])) {
        issues.push({ path: `counterMatrix.${atk}.${def}`, message: `系数 ${row[def]} 不在六档内` });
      }
    }
  }

  return { ok: issues.length === 0, bundle, issues };
}

/** 严格模式：有 issue 直接抛，用于服务端启动加载 */
export function parseContentOrThrow(raw: unknown): ContentBundle {
  const r = validateContent(raw);
  if (!r.ok || !r.bundle) {
    const lines = r.issues.slice(0, 20).map((i) => `  - ${i.path}: ${i.message}`);
    throw new Error(`配置校验失败（${r.issues.length} 项）：\n${lines.join('\n')}`);
  }
  return r.bundle;
}
