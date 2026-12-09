import { Module } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import type { ConfigStore } from '@sanguo/config-schema';

import { PRISMA } from '../../prisma/prisma.module';
import { CONFIG_STORE } from '../../config/config.tokens';
import { WalletModule } from '../wallet/wallet.module';
import { AccountController } from './account.controller';
import { AccountService } from './account.service';
import { ACCOUNT_SERVICE, WALLET_SERVICE } from './account.tokens';
import type { WalletService } from '../wallet/wallet.service';

@Module({
  // AccountService 构造时需要 WalletService（游客首次登录要发初始资源），
  // 之前漏了这一行：测试都是自己拼 TestingModule，所以「单元测试全绿、服务起不来」
  // 这个缺口一直没被发现。
  imports: [WalletModule],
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
