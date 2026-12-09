import { Body, Controller, Get, Inject, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';

import type { Envelope } from '@sanguo/contracts';

import { success } from '../../common/envelope';
import type { SessionedRequest } from '../../common/session.middleware';
import type { TracedRequest } from '../../common/trace.middleware';
import type { AccountService } from '../account/account.service';
import { ACCOUNT_SERVICE } from '../account/account.tokens';
import type { AcquisitionService } from './acquisition.service';
import { ACQUISITION_SERVICE } from './acquisition.tokens';

@Controller('acquisitions')
export class AcquisitionController {
  constructor(
    @Inject(ACQUISITION_SERVICE) private readonly acquisitions: AcquisitionService,
    @Inject(ACCOUNT_SERVICE) private readonly account: AccountService,
  ) {}

  /** 概率公示：与抽样同一份配置，供 NFR-010 核对 */
  @Get(':poolId/probabilities')
  probabilities(@Param('poolId') poolId: string): Envelope<unknown> {
    return success(this.acquisitions.getProbabilities(poolId), 'n/a');
  }

  @Post(':poolId/attempts')
  async pull(
    @Req() req: Request,
    @Param('poolId') poolId: string,
    @Body() body: { times?: number },
  ): Promise<Envelope<unknown>> {
    const traceId = (req as TracedRequest).traceId ?? 'no-trace';
    const s = (req as SessionedRequest).session;
    const { playerId } = await this.account.resolveSession(s?.sid, s?.epoch);
    return success(await this.acquisitions.pull(playerId, poolId, body?.times ?? 1), traceId);
  }
}
