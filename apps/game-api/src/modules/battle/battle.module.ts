import { Module } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import type { ConfigStore } from '@sanguo/config-schema';

import { CONFIG_STORE } from '../../config/config.tokens';
import { PRISMA } from '../../prisma/prisma.module';
import { AccountModule } from '../account/account.module';
import { FormationModule } from '../formation/formation.module';
import { FORMATION_SERVICE } from '../formation/formation.tokens';
import { StageModule } from '../stage/stage.module';
import { STAGE_SERVICE } from '../stage/stage.tokens';
import type { FormationService } from '../formation/formation.service';
import type { StageService } from '../stage/stage.service';
import type { WalletService } from '../wallet/wallet.service';
import { WALLET_SERVICE } from '../account/account.tokens';
import { WalletModule } from '../wallet/wallet.module';
import { BattleController } from './battle.controller';
import { BattleService } from './battle.service';
import { BATTLE_SERVICE } from './battle.tokens';

@Module({
  imports: [AccountModule, FormationModule, StageModule, WalletModule],
  controllers: [BattleController],
  providers: [
    {
      provide: BATTLE_SERVICE,
      useFactory: (
        prisma: PrismaClient,
        config: ConfigStore,
        formation: FormationService,
        stages: StageService,
        wallet: WalletService,
      ) => new BattleService(prisma, config, formation, stages, wallet),
      inject: [PRISMA, CONFIG_STORE, FORMATION_SERVICE, STAGE_SERVICE, WALLET_SERVICE],
    },
  ],
  exports: [BATTLE_SERVICE],
})
export class BattleModule {}
