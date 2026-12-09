/**
 * 键值存储（T-34）
 *
 * 只依赖 `globalThis.localStorage` 的鸭子类型，不 import 'cc'：
 *   - 浏览器 / Cocos Web 构建里它就是 `window.localStorage`
 *   - 单测里换成内存实现
 *   - 隐私模式或原生环境里 localStorage 可能抛异常，所以每次访问都兜住
 *
 * 存什么：deviceId（游客身份的唯一依据）、sessionEpoch、playerId。
 * 不存什么：sid —— 那是 HttpOnly Cookie，JS 读不到，也不该读得到。
 */

export interface KeyValueStore {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
}

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function resolveLocalStorage(): StorageLike | null {
  try {
    const g = globalThis as unknown as { localStorage?: StorageLike };
    return g.localStorage ?? null;
  } catch {
    // 某些环境下访问 localStorage 本身就抛（隐私模式/跨源沙箱）
    return null;
  }
}

/** 内存实现：单测与「存储不可用」时的降级 */
export function createMemoryStore(seed: Record<string, string> = {}): KeyValueStore {
  const map = new Map<string, string>(Object.entries(seed));
  return {
    get: (key) => map.get(key) ?? null,
    set: (key, value) => void map.set(key, value),
    remove: (key) => void map.delete(key),
  };
}

/**
 * 浏览器实现。带命名空间前缀，避免和同域其他页面的键打架。
 * localStorage 不可用时**自动降级为内存**——不能因为存不了 deviceId 就让游戏起不来，
 * 代价是这次会话换个设备就是新账号，但至少能玩。
 */
export function createBrowserStore(namespace = 'sanguo'): KeyValueStore {
  const backing = resolveLocalStorage();
  if (!backing) return createMemoryStore();
  const ns = `${namespace}.`;
  return {
    get(key) {
      try {
        return backing.getItem(ns + key);
      } catch {
        return null;
      }
    },
    set(key, value) {
      try {
        backing.setItem(ns + key, value);
      } catch {
        // 配额满 / 隐私模式：静默失败，不影响主流程
      }
    },
    remove(key) {
      try {
        backing.removeItem(ns + key);
      } catch {
        // 同上
      }
    },
  };
}
