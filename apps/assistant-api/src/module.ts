import { Global, Module } from '@nestjs/common';
import { join } from 'node:path';

import { loadContentFromDist } from '../../game-api/src/config/config.loader';
import { AssistantController } from './controller';
import { createLlmClient, type LlmClient } from './llm';
import { AssistantService } from './service';
import { ASSISTANT_SERVICE, CONFIG_STORE } from './tokens';

/**
 * 水镜模块。
 *
 * 配置直接复用 game-api 的加载器：同一份 content/dist，避免两个服务各读一套解析逻辑。
 * 若日后拆仓库，把 loader 上移到 packages/config-schema 即可（目前它依赖 node:fs，
 * 放共享包会违反「共享包零 IO」的约定，故暂借）。
 */
@Global()
@Module({
  controllers: [AssistantController],
  providers: [
    {
      provide: CONFIG_STORE,
      useFactory: () => loadContentFromDist(process.env.CONTENT_DIST_DIR ?? join(process.cwd(), 'content', 'dist')).store,
    },
    {
      provide: ASSISTANT_SERVICE,
      useFactory: (store: ReturnType<typeof loadContentFromDist>['store']) => {
        const apiKey = process.env.LLM_API_KEY ?? '';
        const llm: LlmClient | null = apiKey
          ? createLlmClient({
              baseUrl: process.env.LLM_BASE_URL ?? 'https://api.deepseek.com',
              apiKey,
              timeoutMs: Number(process.env.LLM_TIMEOUT_MS ?? 8000),
            })
          : null;

        return new AssistantService(store, llm, {});
      },
      inject: [CONFIG_STORE],
    },
  ],
  exports: [ASSISTANT_SERVICE],
})
export class AssistantModule {}
