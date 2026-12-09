/** 账号与钱包模块的依赖 token（显式注入，避免依赖 emitDecoratorMetadata） */
export const ACCOUNT_SERVICE = Symbol('ACCOUNT_SERVICE');
export const WALLET_SERVICE = Symbol('WALLET_SERVICE');
