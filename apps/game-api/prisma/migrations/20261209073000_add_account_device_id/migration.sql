-- 游客身份的设备绑定：docs/05「同设备重复调用返回同一账号」的落地依据
-- 可空：种子数据的内置对手没有设备；绑定正式账号后可清空
ALTER TABLE `account` ADD COLUMN `device_id` VARCHAR(64) NULL;

CREATE UNIQUE INDEX `account_device_id_key` ON `account`(`device_id`);
