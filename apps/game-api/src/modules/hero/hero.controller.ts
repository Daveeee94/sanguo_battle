import { Controller, Get, Inject, Param, Req } from '@nestjs/common';
import type { Request } from 'express';

import type { Envelope, HeroSummary } from '@sanguo/contracts';

import { success } from '../../common/envelope';
import type { SessionedRequest } from '../../common/session.middleware';
import type { TracedRequest } from '../../common/trace.middleware';
import type { AccountService } from '../account/account.service';
import { ACCOUNT_SERVICE } from '../account/account.tokens';
import { HERO_SERVICE } from '../hero/hero.tokens';
import type { HeroService } from '../hero/hero.service';

@Controller('heroes')
export class HeroController {
  constructor(
    @Inject(HERO_SERVICE) private readonly heroes: HeroService,
    @Inject(ACCOUNT_SERVICE) private readonly account: AccountService,
  ) {}

  @Get()
  async list(@Req() req: Request): Promise<Envelope<{ items: HeroSummary[]; total: number }>> {
    const traceId = (req as TracedRequest).traceId ?? 'no-trace';
    const s = (req as SessionedRequest).session;
    const { playerId } = await this.account.resolveSession(s?.sid, s?.epoch);
    const items = await this.heroes.listHeroes(playerId);
    return success({ items, total: items.length }, traceId);
  }

  @Get(':id')
  async detail(@Req() req: Request, @Param('id') id: string): Promise<Envelope<HeroSummary>> {
    const traceId = (req as TracedRequest).traceId ?? 'no-trace';
    const s = (req as SessionedRequest).session;
    const { playerId } = await this.account.resolveSession(s?.sid, s?.epoch);
    return success(await this.heroes.getHero(playerId, id), traceId);
  }
}
