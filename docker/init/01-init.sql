-- 初始化脚本：仅在数据卷为空时执行一次
-- 目的：确保时区与字符集符合 docs/04 §1 的约定（UTF-8、UTC）

SET GLOBAL time_zone = '+00:00';

-- 校验：库必须存在且为 utf8mb4
-- （MYSQL_DATABASE 已由 compose 环境变量创建，此处仅确认字符集）
ALTER DATABASE `sanguo` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;

-- 测试库：docs/07 §1 要求每次跑测试前重建
CREATE DATABASE IF NOT EXISTS `sanguo_test`
  CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;

-- 影子库：Prisma 迁移用来重放迁移历史（docs/04 §6）
-- 用 root 连接（见 apps/game-api/.env 的 SHADOW_DATABASE_URL），故此处交给 root 建
CREATE DATABASE IF NOT EXISTS `sanguo_shadow`
  CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;

GRANT ALL PRIVILEGES ON `sanguo`.* TO 'sanguo'@'%';
GRANT ALL PRIVILEGES ON `sanguo_test`.* TO 'sanguo'@'%';
FLUSH PRIVILEGES;
