import 'reflect-metadata';

import { NestFactory } from '@nestjs/core';

import { AppModule } from './app.module';
import { corsMiddleware } from './common/cors.middleware';
import { AllExceptionsFilter } from './common/exception.filter';
import { sessionMiddleware } from './common/session.middleware';
import { traceMiddleware } from './common/trace.middleware';

const DEFAULT_PORT = 3001;

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, {
    // 业务日志走结构化输出，关掉 Nest 默认的行式日志
    logger: ['error', 'warn'],
  });

  // CORS 必须排在最前：预检请求不该经过 traceId / 会话解析
  app.use(corsMiddleware);
  // 顺序有意义：先有 traceId，异常过滤器才能记到它
  app.use(traceMiddleware);
  app.use(sessionMiddleware);
  app.useGlobalFilters(new AllExceptionsFilter());
  app.setGlobalPrefix('v1', { exclude: ['healthz'] });

  const port = Number(process.env.PORT ?? DEFAULT_PORT);
  await app.listen(port);
  console.log(JSON.stringify({ level: 'info', msg: 'game-api listening', port }));
}

void bootstrap();
