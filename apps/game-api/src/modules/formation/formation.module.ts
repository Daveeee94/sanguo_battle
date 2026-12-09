import { Module } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import type { ConfigStore } from '@sanguo/config-schema';

import { CONFIG_STORE } from '../../config/config.tokens';
import { PRISMA } from '../../prisma/prisma.module';
import { AccountModule } from '../account/account.module';
import { FormationController } from './formation.controller';
import { FormationService } from './formation.service';
import { FORMATION_SERVICE } from './formation.tokens';

@Module({
  imports: [AccountModule],
  controllers: [FormationController],
  providers: [
    {
      provide: FORMATION_SERVICE,
      useFactory: (prisma: PrismaClient, config: ConfigStore) => new FormationService(prisma, config),
      inject: [PRISMA, CONFIG_STORE],
    },
  ],
  exports: [FORMATION_SERVICE],
})
export class FormationModule {}
