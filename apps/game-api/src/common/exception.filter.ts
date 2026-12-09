/**
 * 全局异常出口（docs/02 §5.3）
 *
 * 唯一出口：所有异常在这里映射为统一信封，禁止 200 包错误、禁止把堆栈返回前端。
 * 映射逻辑抽成纯函数 mapException()，便于单测（不依赖 Nest 运行时）。
 */

import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
} from '@nestjs/common';
import type { Response } from 'express';

import { ERROR_HTTP_STATUS, type ErrorCode, type Envelope } from '@sanguo/contracts';

import { AppError } from './app-error';
import { failure } from './envelope';
import { ulid } from './ulid';

export interface MappedError {
  status: number;
  body: Envelope<null>;
  /** 需要进日志的原始异常；null 表示无需记录（预期内错误） */
  log: unknown | null;
}

function isAppError(e: unknown): e is AppError {
  return e instanceof AppError;
}

/** 把任意异常映射为 HTTP 状态 + 统一信封 */
export function mapException(exception: unknown, traceId: string): MappedError {
  if (isAppError(exception)) {
    const code: ErrorCode = exception.code;
    return {
      status: ERROR_HTTP_STATUS[code],
      body: failure(code, traceId, exception.message),
      // 预期内业务错误不记堆栈，避免日志噪音
      log: null,
    };
  }

  return {
    status: ERROR_HTTP_STATUS.INTERNAL,
    // 对外只给通用码与通用文案，细节留在日志里
    body: failure('INTERNAL', traceId, ''),
    log: exception,
  };
}

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<{ traceId?: string; method?: string; url?: string }>();

    const traceId = req?.traceId ?? ulid();
    const mapped = mapException(exception, traceId);

    if (mapped.log !== null) {
      // 真实项目此处接结构化日志；T-05 阶段先落到 stderr，字段与 docs/02 §5.2 对齐
      console.error(
        JSON.stringify({
          level: 'error',
          traceId,
          method: req?.method,
          url: req?.url,
          code: mapped.body.code,
          error:
            mapped.log instanceof Error
              ? { name: mapped.log.name, message: mapped.log.message }
              : String(mapped.log),
        }),
      );
    }

    res.status(mapped.status).json(mapped.body);
  }
}
