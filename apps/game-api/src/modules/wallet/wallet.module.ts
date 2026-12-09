import { Module } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';

import { PRISMA } from '../../prisma/prisma.module';
import { WALLET_SERVICE } from '../account/account.tokens';
import { WalletService } from './wallet.service';

@Module({
  providers: [
    {
      provide: WALLET_SERVICE,
      useFactory: (prisma: PrismaClient) => new WalletService(prisma),
      inject: [PRISMA],
    },
  ],
  exports: [WALLET_SERVICE],
})
export class WalletModule {}
