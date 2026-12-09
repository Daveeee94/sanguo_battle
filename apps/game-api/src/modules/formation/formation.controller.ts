import { Body, Controller, Get, Inject, Param, Put, Req } from '@nestjs/common';
import type { Request } from 'express';

import type { Envelope, FormationSaveRequest } from '@sanguo/contracts';

import { success } from '../../common/envelope';
import type { SessionedRequest } from '../../common/session.middleware';
import type { TracedRequest } from '../../common/trace.middleware';
import type { AccountService } from '../account/account.service';
import { ACCOUNT_SERVICE } from '../account/account.tokens';
import type { FormationService } from './formation.service';
import { FORMATION_SERVICE } from './formation.tokens';

@Controller('formations')
export class FormationController {
  constructor(
    @Inject(FORMATION_SERVICE) private readonly formations: FormationService,
    @Inject(ACCOUNT_SERVICE) private readonly account: AccountService,
  ) {}

  @Get(':index')
  async get(@Req() req: Request, @Param('index') index: string): Promise<Envelope<unknown>> {
    const traceId = (req as TracedRequest).traceId ?? 'no-trace';
    const s = (req as SessionedRequest).session;
    const { playerId } = await this.account.resolveSession(s?.sid, s?.epoch);
    return success(await this.formations.getFormation(playerId, Number(index)), traceId);
  }

  @Put(':index')
  async put(
    @Req() req: Request,
    @Param('index') index: string,
    @Body() body: FormationSaveRequest,
  ): Promise<Envelope<unknown>> {
    const traceId = (req as TracedRequest).traceId ?? 'no-trace';
    const s = (req as SessionedRequest).session;
    const { playerId } = await this.account.resolveSession(s?.sid, s?.epoch);
    return success(await this.formations.save(playerId, Number(index), body), traceId);
  }
}
