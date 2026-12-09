/** 客户端配置（T-34） */

/** 报给服务端用于灰度与兼容判断 */
export const CLIENT_VERSION = '0.1.0-demo';

/**
 * 本机开发用地址。写死在这里是刻意的：
 *   Demo 阶段只有一台服务端，没有多环境切换的需求，
 *   加一层「环境配置 + 构建注入」只会让排查时多一个「到底读的哪个值」的问题。
 */
export const DEFAULT_API_BASE_URL = 'http://localhost:3001/v1';
