import { Module } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import type { ConfigStore } from '@sanguo/config-schema';

import { CONFIG_STORE } from '../../config/config.tokens';
import { PRISMA } from '../../prisma/prisma.module';
import { AccountModule } from '../account/account.module';
import { CodexController } from './codex.controller';
import { CodexService } from './codex.service';
import { CODEX_SERVICE } from './codex.tokens';

@Module({
  imports: [AccountModule],
  controllers: [CodexController],
  providers: [
    {
      provide: CODEX_SERVICE,
      useFactory: (prisma: PrismaClient, config: ConfigStore) => new CodexService(prisma, config),
      inject: [PRISMA, CONFIG_STORE],
    },
  ],
  exports: [CODEX_SERVICE],
})
export class CodexModule {}
