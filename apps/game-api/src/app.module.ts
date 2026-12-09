import { Module } from '@nestjs/common';

import { CommonModule } from './common/common.module';
import { ConfigModule } from './config/config.module';
import { AccountModule } from './modules/account/account.module';
import { HeroModule } from './modules/hero/hero.module';
import { FormationModule } from './modules/formation/formation.module';
import { GrowthModule } from './modules/growth/growth.module';
import { AcquisitionModule } from './modules/acquisition/acquisition.module';
import { CodexModule } from './modules/codex/codex.module';
import { StageModule } from './modules/stage/stage.module';
import { BattleModule } from './modules/battle/battle.module';
import { WalletModule } from './modules/wallet/wallet.module';
import { PrismaModule } from './prisma/prisma.module';

@Module({
  imports: [PrismaModule, ConfigModule, CommonModule, WalletModule, AccountModule, HeroModule, FormationModule, GrowthModule, AcquisitionModule, CodexModule, StageModule, BattleModule],
})
export class AppModule {}
