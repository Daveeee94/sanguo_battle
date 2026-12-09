import { Body, Controller, Inject, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';

import type { AssistantMessageRequest } from '@sanguo/contracts';

import type { AssistantEvent, AssistantService } from './service';
import { ASSISTANT_SERVICE } from './tokens';

@Controller()
export class AssistantController {
  constructor(@Inject(ASSISTANT_SERVICE) private readonly assistant: AssistantService) {}

  /**
   * POST /v1/assistant/messages —— SSE 流式
   *
   * 事件顺序保证：start 第一，done/error 互斥且唯一收尾（docs/05 §2）。
   */
  @Post('assistant/messages')
  async send(
    @Req() req: Request,
    @Res() res: Response,
    @Body() body: AssistantMessageRequest,
  ): Promise<void> {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });

    const write = (e: AssistantEvent): void => {
      res.write(`event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`);
    };

    const playerId = (req as unknown as { session?: { playerId?: string } }).session?.playerId;

    try {
      for await (const e of this.assistant.respond({
        question: body?.question ?? '',
        personalize: body?.personalize !== false,
        messageId: body?.messageId ?? '',
        ...(playerId ? { playerId } : {}),
      })) {
        write(e);
      }
    } catch {
      write({ event: 'error', data: { code: 'INTERNAL', message: '水镜出神了', retryable: true } });
    } finally {
      res.end();
    }
  }
}
