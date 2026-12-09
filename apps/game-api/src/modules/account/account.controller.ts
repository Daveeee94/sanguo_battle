import { Controller, Get, Inject, Post, Req, Res, Body } from '@nestjs/common';
import type { Request, Response } from 'express';

import type { BootstrapResponse, Envelope, GuestSessionResponse } from '@sanguo/contracts';

import { success } from '../../common/envelope';
import { SESSION_COOKIE } from '../../common/session.middleware';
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
    @Res({ passthrough: true }) res: Response,
    @Body() body: { deviceId?: string; clientVersion?: string },
  ): Promise<Envelope<GuestSessionResponse>> {
    const traceId = (req as TracedRequest).traceId ?? 'no-trace';
    const data = await this.account.createGuestSession({
      deviceId: body?.deviceId ?? '',
      clientVersion: body?.clientVersion ?? 'unknown',
    });

    // 会话靠 Cookie 携带（docs/05 §1：中间件只认 Cookie 里的 sid）。
    // 之前这里没下发过 Cookie —— 单元测试都是手写请求头模拟的，
    // 所以「接口能测通、真实客户端永远 401」这个缺口一直没暴露。
    res.cookie(SESSION_COOKIE, data.accountId, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: 30 * 24 * 60 * 60 * 1000,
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
