/**
 * ULID 生成（26 位 Crockford Base32）
 *
 * 为何不用 uuid：ULID 字典序即时间序，配合 char(26) 主键避免 InnoDB 页分裂（ADR-017）。
 * 为何不用第三方包：实现只有 40 行，少一个依赖少一次供应链风险。
 */

import { randomBytes } from 'node:crypto';

const ENCODING = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const ENCODING_LEN = 32;
const TIME_LEN = 10;
const RANDOM_LEN = 16;

function encodeTime(now: number, len: number): string {
  let out = '';
  let t = now;
  for (let i = len - 1; i >= 0; i--) {
    const mod = t % ENCODING_LEN;
    out = ENCODING[mod] + out;
    t = (t - mod) / ENCODING_LEN;
  }
  return out;
}

function encodeRandom(len: number): string {
  const bytes = randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) {
    out += ENCODING[bytes[i]! % ENCODING_LEN];
  }
  return out;
}

/** 生成 26 位 ULID，单调时间前缀保证同类实体的插入局部性 */
export function ulid(now: number = Date.now()): string {
  return encodeTime(now, TIME_LEN) + encodeRandom(RANDOM_LEN);
}

/** 校验是否合法 ULID（长度与字符集），用于入参校验 */
export function isUlid(value: string): boolean {
  if (value.length !== TIME_LEN + RANDOM_LEN) return false;
  for (const ch of value) {
    if (!ENCODING.includes(ch)) return false;
  }
  return true;
}
