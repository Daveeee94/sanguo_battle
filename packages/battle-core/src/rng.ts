/**
 * 确定性随机（T-21，NFR-003）
 *
 * 三条要求：
 *   1. 同种子同序列 —— 否则前后端对拍无意义
 *   2. 游标可记录 —— 回放时按 cursor 快进，不必存整段随机序列
 *   3. 不得用 Math.random / Date.now（HR-02，守卫会拦）
 *
 * 算法用 mulberry32：32 位状态、实现 10 行、分布足够。
 * 不追求密码学强度——战斗随机只需可复现，不需要不可预测
 * （种子本身在服务端，客户端拿不到，见 HR-04）。
 */

export class DeterministicRng {
  private state: number;
  private _cursor: number;

  constructor(seed: string, startCursor = 0) {
    this.state = hashSeed(seed);
    this._cursor = 0;
    // 快进到指定游标，用于断线续战与回放
    for (let i = 0; i < startCursor; i++) this.nextUint32();
  }

  get cursor(): number {
    return this._cursor;
  }

  nextUint32(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    this._cursor += 1;
    return (t ^ (t >>> 14)) >>> 0;
  }

  /** 闭区间整数 [min, max] */
  nextInt(min: number, max: number): number {
    if (max < min) throw new Error(`nextInt 区间非法: ${min} > ${max}`);
    const span = max - min + 1;
    return min + (this.nextUint32() % span);
  }

  /** 万分比区间 [minBp, maxBp]，用于伤害浮动 */
  nextBp(minBp: number, maxBp: number): number {
    return this.nextInt(minBp, maxBp);
  }

  /** 按万分比概率判定（9000 = 90%） */
  chanceBp(pBp: number): boolean {
    if (pBp <= 0) return false;
    if (pBp >= 10000) return true;
    return this.nextInt(1, 10000) <= pBp;
  }
}

/** FNV-1a 32 位：把字符串种子压成状态，保证跨端一致 */
export function hashSeed(seed: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}
