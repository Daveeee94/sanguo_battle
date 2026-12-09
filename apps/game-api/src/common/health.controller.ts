/**
 * 健康检查（供 Docker / 本地探活）
 *
 * 只回答「进程是否活着且信封可用」，不探数据库——DB 探活后续再加独立端点。
 */

import { Controller, Get, Req } from '@nestjs/common';
import type { Request } from 'express';

import type { Envelope } from '@sanguo/contracts';

import { success } from './envelope';
import type { TracedRequest } from './trace.middleware';

@Controller()
export class HealthController {
  @Get('healthz')
  healthz(@Req() req: Request): Envelope<{ status: 'ok'; uptimeSec: number }> {
    const traceId = (req as TracedRequest).traceId ?? 'no-trace';
    return success({ status: 'ok' as const, uptimeSec: Math.floor(process.uptime()) }, traceId);
  }
}
