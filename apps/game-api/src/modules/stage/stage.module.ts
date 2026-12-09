import { Module } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import type { ConfigStore } from '@sanguo/config-schema';

import { CONFIG_STORE } from '../../config/config.tokens';
import { PRISMA } from '../../prisma/prisma.module';
import { AccountModule } from '../account/account.module';
import { StageController } from './stage.controller';
import { StageService } from './stage.service';
import { STAGE_SERVICE } from './stage.tokens';

@Module({
  imports: [AccountModule],
  controllers: [StageController],
  providers: [
    {
      provide: STAGE_SERVICE,
      useFactory: (prisma: PrismaClient, config: ConfigStore) => new StageService(prisma, config),
      inject: [PRISMA, CONFIG_STORE],
    },
  ],
  exports: [STAGE_SERVICE],
})
export class StageModule {}
