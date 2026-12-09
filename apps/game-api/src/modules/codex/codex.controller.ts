import { Controller, Get, Inject, Param, Req } from '@nestjs/common';
import type { Request } from 'express';

import type { Envelope } from '@sanguo/contracts';

import { success } from '../../common/envelope';
import type { SessionedRequest } from '../../common/session.middleware';
import type { TracedRequest } from '../../common/trace.middleware';
import type { AccountService } from '../account/account.service';
import { ACCOUNT_SERVICE } from '../account/account.tokens';
import type { CodexService } from './codex.service';
import { CODEX_SERVICE } from './codex.tokens';

@Controller('codex')
export class CodexController {
  constructor(
    @Inject(CODEX_SERVICE) private readonly codex: CodexService,
    @Inject(ACCOUNT_SERVICE) private readonly account: AccountService,
  ) {}

  @Get()
  async list(@Req() req: Request): Promise<Envelope<unknown>> {
    const traceId = (req as TracedRequest).traceId ?? 'no-trace';
    const s = (req as SessionedRequest).session;
    const { playerId } = await this.account.resolveSession(s?.sid, s?.epoch);
    return success(await this.codex.list(playerId), traceId);
  }

  @Get(':entryId')
  async detail(@Req() req: Request, @Param('entryId') entryId: string): Promise<Envelope<unknown>> {
    const traceId = (req as TracedRequest).traceId ?? 'no-trace';
    const s = (req as SessionedRequest).session;
    const { playerId } = await this.account.resolveSession(s?.sid, s?.epoch);
    await this.codex.assertEntryExists(entryId);
    return success(await this.codex.detail(playerId, entryId), traceId);
  }
}
