import { Controller, Get, Inject, Post, Req, Body } from '@nestjs/common';
import type { Request } from 'express';

import type { BootstrapResponse, Envelope, GuestSessionResponse } from '@sanguo/contracts';

import { success } from '../../common/envelope';
import type { SessionedRequest } from '../../common/session.middleware';
import type { TracedRequest } from '../../common/trace.middleware';
import { AccountService } from './account.service';
import { ACCOUNT_SERVICE } from './account.tokens';

@Controller()
export class AccountController {
  constructor(@Inject(ACCOUNT_SERVICE) private readonly account: AccountService) {}

  /** POST /v1/sessions/guest —— 游客登录（幂等：同 deviceId 返回同一账号） */
  @Post('sessions/guest')
  async guest(
    @Req() req: Request,
    @Body() body: { deviceId?: string; clientVersion?: string },
  ): Promise<Envelope<GuestSessionResponse>> {
    const traceId = (req as TracedRequest).traceId ?? 'no-trace';
    const data = await this.account.createGuestSession({
      deviceId: body?.deviceId ?? '',
      clientVersion: body?.clientVersion ?? 'unknown',
    });
    return success(data, traceId);
  }

  /** GET /v1/player/bootstrap —— 主城摘要，需有效会话与代际 */
  @Get('player/bootstrap')
  async bootstrap(@Req() req: Request): Promise<Envelope<BootstrapResponse>> {
    const traceId = (req as TracedRequest).traceId ?? 'no-trace';
    const session = (req as SessionedRequest).session;
    const { playerId } = await this.account.resolveSession(session?.sid, session?.epoch);
    return success(await this.account.getBootstrap(playerId), traceId);
  }
}
