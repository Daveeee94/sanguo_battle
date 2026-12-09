import { Module } from '@nestjs/common';

import { HealthController } from './health.controller';

/**
 * 横切能力模块：健康检查。
 *
 * 异常过滤器与中间件不放在这里——它们需要在 main.ts 里以 apply()/useGlobalFilters()
 * 的形式挂载，挂载点集中在启动文件，避免「在模块里注册了一半」的错觉。
 */
@Module({
  controllers: [HealthController],
})
export class CommonModule {}
