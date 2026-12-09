import { describe, expect, it } from 'vitest';

import {
  ACCOUNT_KIND,
  ARMS,
  ASSET_ID,
  BATTLE_MODE,
  BATTLE_OUTCOME,
  BATTLE_STATUS,
  BATTLE_TERMINAL_STATUS,
  CODEX_TRACK,
  ERROR_CODE,
  ERROR_HTTP_STATUS,
  ERROR_MESSAGE_ZH,
  FACTION,
  LEDGER_REASON,
  OUTBOX_STATUS,
  RETRYABLE_ERROR_CODES,
  httpStatusOf,
  isRetryable,
} from '../src/index';

/** 除稀有度与适性档位（大写字母，业务约定）外，枚举值一律 snake_case */
const UPPER_CASE_ENUMS = new Set(['RARITY', 'APTITUDE_GRADE']);
const SNAKE = /^[a-z][a-z0-9_]*$/;

describe('枚举字典（docs/04 §5）', () => {
  const groups: Record<string, readonly string[]> = {
    ACCOUNT_KIND,
    BATTLE_MODE,
    BATTLE_STATUS,
    BATTLE_OUTCOME,
    ASSET_ID,
    LEDGER_REASON,
    CODEX_TRACK,
    OUTBOX_STATUS,
    ARMS,
    FACTION,
  };

  it('每个枚举内部无重复值', () => {
    for (const [name, values] of Object.entries(groups)) {
      expect(new Set(values).size, `${name} 存在重复值`).toBe(values.length);
    }
  });

  it('枚举值统一 snake_case（与 docs/04 §5 同字面）', () => {
    for (const [name, values] of Object.entries(groups)) {
      if (UPPER_CASE_ENUMS.has(name)) continue;
      for (const v of values) {
        expect(SNAKE.test(v), `${name}.${v} 不是 snake_case`).toBe(true);
      }
    }
  });

  it('兵力资源 id 是 stamina，不是 energy', () => {
    expect(ASSET_ID).toContain('stamina');
    expect(ASSET_ID as readonly string[]).not.toContain('energy');
  });

  it('资产类目恰好 7 种', () => {
    expect(ASSET_ID.length).toBe(7);
  });

  it('战斗终态是状态枚举的子集', () => {
    for (const s of BATTLE_TERMINAL_STATUS) {
      expect(BATTLE_STATUS).toContain(s);
    }
    expect(BATTLE_TERMINAL_STATUS).toContain('settled');
    expect(BATTLE_TERMINAL_STATUS).toContain('expired');
    expect(BATTLE_TERMINAL_STATUS).not.toContain('active');
  });
});

describe('错误码（docs/05 §4）', () => {
  it('每个错误码都有 HTTP 状态与中文文案，无一遗漏', () => {
    for (const code of ERROR_CODE) {
      expect(ERROR_HTTP_STATUS[code], `${code} 缺 HTTP 状态`).toBeTypeOf('number');
      expect(ERROR_MESSAGE_ZH[code], `${code} 缺文案`).toBeTypeOf('string');
    }
  });

  it('映射表不包含错误码之外的键', () => {
    expect(Object.keys(ERROR_HTTP_STATUS).sort()).toEqual([...ERROR_CODE].sort());
    expect(Object.keys(ERROR_MESSAGE_ZH).sort()).toEqual([...ERROR_CODE].sort());
  });

  it('只有 INTERNAL 与 AI_TIMEOUT 可重试', () => {
    expect(isRetryable('INTERNAL')).toBe(true);
    expect(isRetryable('AI_TIMEOUT')).toBe(true);
    expect(isRetryable('STALE_VERSION')).toBe(false);
    expect(isRetryable('INSUFFICIENT_ASSET')).toBe(false);
    expect(RETRYABLE_ERROR_CODES.length).toBe(2);
  });

  it('关键错误码的 HTTP 语义正确', () => {
    expect(httpStatusOf('OK')).toBe(200);
    expect(httpStatusOf('UNAUTHENTICATED')).toBe(401);
    expect(httpStatusOf('SESSION_REPLACED')).toBe(401);
    expect(httpStatusOf('STALE_VERSION')).toBe(409);
    expect(httpStatusOf('ILLEGAL_ACTION')).toBe(422);
    expect(httpStatusOf('INSUFFICIENT_ASSET')).toBe(422);
    expect(httpStatusOf('LIMIT_REACHED')).toBe(429);
    expect(httpStatusOf('INTERNAL')).toBe(500);
  });

  it('AI_DEGRADED 是正常响应而非失败', () => {
    expect(httpStatusOf('AI_DEGRADED')).toBe(200);
    expect(ERROR_MESSAGE_ZH.AI_DEGRADED).toBe('');
  });
});
