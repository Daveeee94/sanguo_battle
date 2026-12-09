import { Global, Module } from '@nestjs/common';
import { join } from 'node:path';

import { CONFIG_STORE } from './config.tokens';
import { loadContentFromDist } from './config.loader';

/**
 * 配置模块：启动期加载并严格校验。
 * 校验失败直接抛错，进程起不来——优于带着错配置对外服务。
 */
@Global()
@Module({
  providers: [
    {
      provide: CONFIG_STORE,
      useFactory: () => {
        const distDir = process.env.CONTENT_DIST_DIR ?? join(process.cwd(), 'content', 'dist');
        return loadContentFromDist(distDir).store;
      },
    },
  ],
  exports: [CONFIG_STORE],
})
export class ConfigModule {}
