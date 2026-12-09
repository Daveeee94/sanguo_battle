import { Module } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import type { ConfigStore } from '@sanguo/config-schema';

import { CONFIG_STORE } from '../../config/config.tokens';
import { PRISMA } from '../../prisma/prisma.module';
import { AccountModule } from '../account/account.module';
import { WALLET_SERVICE } from '../account/account.tokens';
import { WalletModule } from '../wallet/wallet.module';
import type { WalletService } from '../wallet/wallet.service';
import { GrowthController } from './growth.controller';
import { GrowthService } from './growth.service';
import { GROWTH_SERVICE } from './growth.tokens';

@Module({
  imports: [AccountModule, WalletModule],
  controllers: [GrowthController],
  providers: [
    {
      provide: GROWTH_SERVICE,
      useFactory: (prisma: PrismaClient, wallet: WalletService, config: ConfigStore) =>
        new GrowthService(prisma, wallet, config),
      inject: [PRISMA, WALLET_SERVICE, CONFIG_STORE],
    },
  ],
  exports: [GROWTH_SERVICE],
})
export class GrowthModule {}
