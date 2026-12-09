-- 开战幂等键：docs/05 §3.2「同键返回同一 battleId」
-- 可空：历史数据与无需幂等的内部战斗不受影响；MySQL 唯一索引允许多个 NULL
ALTER TABLE `battle_session` ADD COLUMN `idempotency_key` VARCHAR(64) NULL;

-- 按玩家维度唯一：不同玩家的同一个 key 互不干扰（客户端 key 不保证全局唯一）
CREATE UNIQUE INDEX `uq_battle_idem` ON `battle_session`(`player_id`, `idempotency_key`);
