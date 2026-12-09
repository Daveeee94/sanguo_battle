/**
 * Prisma 客户端提供者
 *
 * 用显式 token 注入而非按类型注入：vitest 走 esbuild，不生成 emitDecoratorMetadata，
 * 构造函数按类型注入会在测试里静默失败（T-05 已踩过）。
 */

import { Global, Module, type OnModuleDestroy } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

export const PRISMA = Symbol('PRISMA');

export class PrismaService extends PrismaClient implements OnModuleDestroy {
  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}

@Global()
@Module({
  providers: [{ provide: PRISMA, useFactory: () => new PrismaService() }],
  exports: [PRISMA],
})
export class PrismaModule {}
