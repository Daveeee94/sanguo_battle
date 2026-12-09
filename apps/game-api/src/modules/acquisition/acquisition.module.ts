import { Module } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import type { ConfigStore } from '@sanguo/config-schema';

import { CONFIG_STORE } from '../../config/config.tokens';
import { PRISMA } from '../../prisma/prisma.module';
import { AccountModule } from '../account/account.module';
import { WALLET_SERVICE } from '../account/account.tokens';
import { WalletModule } from '../wallet/wallet.module';
import type { WalletService } from '../wallet/wallet.service';
import { AcquisitionController } from './acquisition.controller';
import { AcquisitionService } from './acquisition.service';
import { ACQUISITION_SERVICE } from './acquisition.tokens';

@Module({
  imports: [AccountModule, WalletModule],
  controllers: [AcquisitionController],
  providers: [
    {
      provide: ACQUISITION_SERVICE,
      useFactory: (prisma: PrismaClient, wallet: WalletService, config: ConfigStore) =>
        new AcquisitionService(prisma, wallet, config),
      inject: [PRISMA, WALLET_SERVICE, CONFIG_STORE],
    },
  ],
  exports: [ACQUISITION_SERVICE],
})
export class AcquisitionModule {}
