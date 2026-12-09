import { Controller, Get, Inject, Req } from '@nestjs/common';
import type { Request } from 'express';

import type { Envelope } from '@sanguo/contracts';

import { success } from '../../common/envelope';
import type { SessionedRequest } from '../../common/session.middleware';
import type { TracedRequest } from '../../common/trace.middleware';
import type { AccountService } from '../account/account.service';
import { ACCOUNT_SERVICE } from '../account/account.tokens';
import type { StageService } from './stage.service';
import { STAGE_SERVICE } from './stage.tokens';

@Controller('stages')
export class StageController {
  constructor(
    @Inject(STAGE_SERVICE) private readonly stages: StageService,
    @Inject(ACCOUNT_SERVICE) private readonly account: AccountService,
  ) {}

  @Get()
  async map(@Req() req: Request): Promise<Envelope<unknown>> {
    const traceId = (req as TracedRequest).traceId ?? 'no-trace';
    const s = (req as SessionedRequest).session;
    const { playerId } = await this.account.resolveSession(s?.sid, s?.epoch);
    return success(await this.stages.listMap(playerId), traceId);
  }
}
