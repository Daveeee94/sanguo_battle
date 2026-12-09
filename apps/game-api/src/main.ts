import 'reflect-metadata';

import { NestFactory } from '@nestjs/core';

import { AppModule } from './app.module';
import { corsMiddleware } from './common/cors.middleware';
import { AllExceptionsFilter } from './common/exception.filter';
import { sessionMiddleware } from './common/session.middleware';
import { traceMiddleware } from './common/trace.middleware';
import { demoResourcesEnabled } from './modules/wallet/wallet.service';

const DEFAULT_PORT = 3001;

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, {
    // 业务日志走结构化输出，关掉 Nest 默认的行式日志
    logger: ['error', 'warn'],
  });

  // 演示资源模式（ADR-033）默认在非生产环境开启。上线忘了设 NODE_ENV=production 时，
  // 这行 warn 是唯一的提示——玩家会拿到免费资源，必须显眼。
  if (demoResourcesEnabled()) {
    console.warn(JSON.stringify({ level: 'warn', msg: '演示资源模式已开启（ADR-033）：新号资源补到下限，上线前须设 NODE_ENV=production' }));
  }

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
