import { Body, Controller, Inject, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';

import type { Envelope, GrowthOp } from '@sanguo/contracts';

import { success } from '../../common/envelope';
import type { SessionedRequest } from '../../common/session.middleware';
import type { TracedRequest } from '../../common/trace.middleware';
import type { AccountService } from '../account/account.service';
import { ACCOUNT_SERVICE } from '../account/account.tokens';
import type { GrowthService } from './growth.service';
import { GROWTH_SERVICE } from './growth.tokens';

interface GrowthBody {
  op: GrowthOp;
  previewVersion?: number;
}

@Controller('heroes')
export class GrowthController {
  constructor(
    @Inject(GROWTH_SERVICE) private readonly growth: GrowthService,
    @Inject(ACCOUNT_SERVICE) private readonly account: AccountService,
  ) {}

  /** POST /v1/heroes/:id/growth —— op=preview 只算不写；其余需带 previewVersion */
  @Post(':id/growth')
  async grow(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() body: GrowthBody,
  ): Promise<Envelope<unknown>> {
    const traceId = (req as TracedRequest).traceId ?? 'no-trace';
    const s = (req as SessionedRequest).session;
    const { playerId } = await this.account.resolveSession(s?.sid, s?.epoch);

    if (body.op === 'preview') {
      // 预览默认按升级计算；客户端可再请求具体操作
      return success(await this.growth.preview(playerId, id, 'level_up'), traceId);
    }

    return success(
      await this.growth.apply(playerId, id, {
        op: body.op,
        previewVersion: body.previewVersion ?? -1,
      }),
      traceId,
    );
  }
}
