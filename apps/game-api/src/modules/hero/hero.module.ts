import { Module } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import type { ConfigStore } from '@sanguo/config-schema';

import { PRISMA } from '../../prisma/prisma.module';
import { CONFIG_STORE } from '../../config/config.tokens';
import { AccountModule } from '../account/account.module';
import { HeroController } from './hero.controller';
import { HeroService } from './hero.service';
import { HERO_SERVICE } from './hero.tokens';

@Module({
  imports: [AccountModule],
  controllers: [HeroController],
  providers: [
    {
      provide: HERO_SERVICE,
      useFactory: (prisma: PrismaClient, config: ConfigStore) => new HeroService(prisma, config),
      inject: [PRISMA, CONFIG_STORE],
    },
  ],
  exports: [HERO_SERVICE],
})
export class HeroModule {}
