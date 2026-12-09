import { Module } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import type { ConfigStore } from '@sanguo/config-schema';

import { PRISMA } from '../../prisma/prisma.module';
import { CONFIG_STORE } from '../../config/config.tokens';
import { AccountController } from './account.controller';
import { AccountService } from './account.service';
import { ACCOUNT_SERVICE, WALLET_SERVICE } from './account.tokens';
import type { WalletService } from '../wallet/wallet.service';

@Module({
  controllers: [AccountController],
  providers: [
    {
      provide: ACCOUNT_SERVICE,
      useFactory: (prisma: PrismaClient, wallet: WalletService, config: ConfigStore) =>
        new AccountService(prisma, wallet, config),
      inject: [PRISMA, WALLET_SERVICE, CONFIG_STORE],
    },
  ],
  exports: [ACCOUNT_SERVICE],
})
export class AccountModule {}
