/**
 * 客户端 ID 生成（T-36）
 *
 * 用途只有两个：开战的 `Idempotency-Key` 与指令的 `commandId`。
 * 两者都对**唯一性**敏感，但都不需要服务端那种时间有序的 ULID：
 *
 *   - 开战幂等键重复 = 拿到上一场战斗（用户双击时正是想要这个）
 *   - commandId 重复 = 服务端直接回放上次响应，玩家那一步等于没生效
 *
 * 所以这里只用「时间前缀 + 随机后缀」：时间前缀让日志可读（能看出先后），
 * 随机后缀保证同一毫秒内的并发不会撞。不引第三方库——Cocos 打包对
 * workspace 依赖不友好，为 8 行代码加一个包不划算。
 */

const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';

function randomPart(length: number): string {
  let out = '';
  for (let i = 0; i < length; i++) {
    out += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
  }
  return out;
}

/** 形如 `m9dd77fa-3x9k2p1q`：时间可读、尾部随机 */
export function newClientId(prefix = ''): string {
  const stamp = Date.now().toString(36);
  const tail = randomPart(8);
  return prefix ? `${prefix}-${stamp}-${tail}` : `${stamp}-${tail}`;
}
