import { Body, Controller, Get, Headers, Inject, Param, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';

import type { BattleCommandRequest, BattleStartRequest, Envelope } from '@sanguo/contracts';

import { success } from '../../common/envelope';
import type { SessionedRequest } from '../../common/session.middleware';
import type { TracedRequest } from '../../common/trace.middleware';
import type { AccountService } from '../account/account.service';
import { ACCOUNT_SERVICE } from '../account/account.tokens';
import type { BattleService } from './battle.service';
import { BATTLE_SERVICE } from './battle.tokens';

@Controller()
export class BattleController {
  constructor(
    @Inject(BATTLE_SERVICE) private readonly battles: BattleService,
    @Inject(ACCOUNT_SERVICE) private readonly account: AccountService,
  ) {}

  /** 开战。Idempotency-Key 必填：同键返回同一场战斗（docs/05 §3.2） */
  @Post('stages/:stageId/battles')
  async start(
    @Req() req: Request,
    @Param('stageId') stageId: string,
    @Body() body: BattleStartRequest,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<Envelope<unknown>> {
    const traceId = (req as TracedRequest).traceId ?? 'no-trace';
    const s = (req as SessionedRequest).session;
    const { playerId } = await this.account.resolveSession(s?.sid, s?.epoch);
    return success(await this.battles.start(playerId, stageId, body, idempotencyKey), traceId);
  }

  /** 提交指令。幂等键是 (battleId, commandId)，版本走 CAS */
  @Post('battles/:battleId/commands')
  async command(
    @Req() req: Request,
    @Param('battleId') battleId: string,
    @Body() body: BattleCommandRequest,
  ): Promise<Envelope<unknown>> {
    const traceId = (req as TracedRequest).traceId ?? 'no-trace';
    const s = (req as SessionedRequest).session;
    const { playerId } = await this.account.resolveSession(s?.sid, s?.epoch);
    return success(await this.battles.submit(playerId, battleId, body), traceId);
  }

  /** 断线恢复：只补 seq > lastEventSeq 的事件 */
  @Get('battles/:battleId')
  async resume(
    @Req() req: Request,
    @Param('battleId') battleId: string,
    @Query('lastEventSeq') lastEventSeq?: string,
  ): Promise<Envelope<unknown>> {
    const traceId = (req as TracedRequest).traceId ?? 'no-trace';
    const s = (req as SessionedRequest).session;
    const { playerId } = await this.account.resolveSession(s?.sid, s?.epoch);
    const seq = Number(lastEventSeq ?? 0);
    return success(await this.battles.resume(playerId, battleId, Number.isFinite(seq) ? seq : 0), traceId);
  }

  /** 回放：快照摘要 + 全量指令 + 逐回合哈希（AC-011） */
  @Get('battles/:battleId/replay')
  async replay(@Req() req: Request, @Param('battleId') battleId: string): Promise<Envelope<unknown>> {
    const traceId = (req as TracedRequest).traceId ?? 'no-trace';
    const s = (req as SessionedRequest).session;
    const { playerId } = await this.account.resolveSession(s?.sid, s?.epoch);
    return success(await this.battles.replayOf(playerId, battleId), traceId);
  }
}
