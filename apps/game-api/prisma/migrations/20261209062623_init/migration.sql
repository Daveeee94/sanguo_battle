-- CreateTable
CREATE TABLE `account` (
    `id` CHAR(26) NOT NULL,
    `kind` VARCHAR(16) NOT NULL DEFAULT 'guest',
    `session_epoch` INTEGER NOT NULL DEFAULT 1,
    `last_login_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `deleted_at` DATETIME(3) NULL,
    `created_by` VARCHAR(64) NULL,

    INDEX `idx_account_kind_created`(`kind`, `created_at` DESC),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `player` (
    `id` CHAR(26) NOT NULL,
    `account_id` CHAR(26) NOT NULL,
    `nickname` VARCHAR(32) NOT NULL DEFAULT '主公',
    `level` INTEGER NOT NULL DEFAULT 1,
    `exp` INTEGER NOT NULL DEFAULT 0,
    `guide_step` INTEGER NOT NULL DEFAULT 0,
    `assistant_personalize` BOOLEAN NOT NULL DEFAULT true,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `deleted_at` DATETIME(3) NULL,
    `created_by` VARCHAR(64) NULL,

    UNIQUE INDEX `player_account_id_key`(`account_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `player_hero` (
    `id` CHAR(26) NOT NULL,
    `player_id` CHAR(26) NOT NULL,
    `hero_template_id` VARCHAR(32) NOT NULL,
    `level` INTEGER NOT NULL DEFAULT 1,
    `star` INTEGER NOT NULL DEFAULT 1,
    `awaken` INTEGER NOT NULL DEFAULT 0,
    `aptitude` JSON NOT NULL,
    `is_locked` BOOLEAN NOT NULL DEFAULT false,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `deleted_at` DATETIME(3) NULL,
    `created_by` VARCHAR(64) NULL,

    INDEX `idx_hero_player`(`player_id`, `level` DESC),
    INDEX `idx_hero_player_template`(`player_id`, `hero_template_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `formation` (
    `id` CHAR(26) NOT NULL,
    `player_id` CHAR(26) NOT NULL,
    `index` INTEGER NOT NULL DEFAULT 0,
    `slots` JSON NOT NULL,
    `leader_hero_id` CHAR(26) NULL,
    `version` INTEGER NOT NULL DEFAULT 1,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `deleted_at` DATETIME(3) NULL,
    `created_by` VARCHAR(64) NULL,

    UNIQUE INDEX `uq_formation_player_index`(`player_id`, `index`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `wallet` (
    `id` CHAR(26) NOT NULL,
    `player_id` CHAR(26) NOT NULL,
    `asset_id` VARCHAR(32) NOT NULL,
    `balance` BIGINT NOT NULL DEFAULT 0,
    `version` INTEGER NOT NULL DEFAULT 1,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `deleted_at` DATETIME(3) NULL,
    `created_by` VARCHAR(64) NULL,

    UNIQUE INDEX `uq_wallet_player_asset`(`player_id`, `asset_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `asset_ledger` (
    `id` CHAR(26) NOT NULL,
    `player_id` CHAR(26) NOT NULL,
    `txn_id` VARCHAR(64) NOT NULL,
    `line_no` INTEGER NOT NULL DEFAULT 0,
    `asset_id` VARCHAR(32) NOT NULL,
    `delta_amount` BIGINT NOT NULL,
    `balance_after` BIGINT NOT NULL,
    `reason` VARCHAR(64) NOT NULL,
    `config_version` VARCHAR(32) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `deleted_at` DATETIME(3) NULL,
    `created_by` VARCHAR(64) NULL,

    INDEX `idx_ledger_player_time`(`player_id`, `created_at` DESC),
    INDEX `idx_ledger_reason_time`(`reason`, `created_at` DESC),
    UNIQUE INDEX `uq_ledger_txn`(`player_id`, `txn_id`, `line_no`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `pity_state` (
    `id` CHAR(26) NOT NULL,
    `player_id` CHAR(26) NOT NULL,
    `pity_group_id` VARCHAR(32) NOT NULL,
    `period_id` VARCHAR(32) NOT NULL,
    `counter` INTEGER NOT NULL DEFAULT 0,
    `total` INTEGER NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `deleted_at` DATETIME(3) NULL,
    `created_by` VARCHAR(64) NULL,

    UNIQUE INDEX `uq_pity`(`player_id`, `pity_group_id`, `period_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `stage_progress` (
    `id` CHAR(26) NOT NULL,
    `player_id` CHAR(26) NOT NULL,
    `stage_id` VARCHAR(32) NOT NULL,
    `stars` INTEGER NOT NULL DEFAULT 0,
    `first_clear_at` DATETIME(3) NULL,
    `clear_count` INTEGER NOT NULL DEFAULT 0,
    `fail_streak` INTEGER NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `deleted_at` DATETIME(3) NULL,
    `created_by` VARCHAR(64) NULL,

    INDEX `idx_stage_player_clear`(`player_id`, `first_clear_at`),
    UNIQUE INDEX `uq_stage_player`(`player_id`, `stage_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `battle_session` (
    `id` CHAR(26) NOT NULL,
    `player_id` CHAR(26) NOT NULL,
    `stage_id` VARCHAR(32) NULL,
    `mode` VARCHAR(16) NOT NULL DEFAULT 'story',
    `status` VARCHAR(16) NOT NULL DEFAULT 'active',
    `version` INTEGER NOT NULL DEFAULT 0,
    `state` JSON NOT NULL,
    `state_hash` CHAR(64) NOT NULL,
    `init_snapshot` JSON NOT NULL,
    `rules_version` VARCHAR(32) NOT NULL,
    `core_build` VARCHAR(32) NOT NULL,
    `seed` VARCHAR(64) NOT NULL,
    `rng_cursor` INTEGER NOT NULL DEFAULT 0,
    `last_event_seq` INTEGER NOT NULL DEFAULT 0,
    `settled_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `deleted_at` DATETIME(3) NULL,
    `created_by` VARCHAR(64) NULL,

    INDEX `idx_battle_player_status`(`player_id`, `status`),
    INDEX `idx_battle_status_created`(`status`, `created_at`),
    INDEX `idx_battle_stage`(`stage_id`, `created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `battle_command` (
    `id` CHAR(26) NOT NULL,
    `battle_id` CHAR(26) NOT NULL,
    `seq` INTEGER NOT NULL,
    `command_id` VARCHAR(64) NOT NULL,
    `request_hash` CHAR(64) NOT NULL,
    `payload` JSON NOT NULL,
    `result_events` JSON NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `deleted_at` DATETIME(3) NULL,
    `created_by` VARCHAR(64) NULL,

    UNIQUE INDEX `uq_cmd_seq`(`battle_id`, `seq`),
    UNIQUE INDEX `uq_cmd_idem`(`battle_id`, `command_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `battle_settlement` (
    `id` CHAR(26) NOT NULL,
    `battle_id` CHAR(26) NOT NULL,
    `outcome` VARCHAR(16) NOT NULL,
    `stars` INTEGER NOT NULL DEFAULT 0,
    `first_clear` BOOLEAN NOT NULL DEFAULT false,
    `drops` JSON NOT NULL,
    `damage_dealt` BIGINT NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `deleted_at` DATETIME(3) NULL,
    `created_by` VARCHAR(64) NULL,

    UNIQUE INDEX `battle_settlement_battle_id_key`(`battle_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `arena_defense_snapshot` (
    `id` CHAR(26) NOT NULL,
    `player_id` CHAR(26) NOT NULL,
    `season_id` VARCHAR(32) NOT NULL,
    `formation_snapshot` JSON NOT NULL,
    `power` BIGINT NOT NULL DEFAULT 0,
    `is_builtin` BOOLEAN NOT NULL DEFAULT false,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `deleted_at` DATETIME(3) NULL,
    `created_by` VARCHAR(64) NULL,

    INDEX `idx_defense_season_builtin`(`season_id`, `is_builtin`, `power`),
    UNIQUE INDEX `uq_defense_season_player`(`season_id`, `player_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `arena_rating` (
    `id` CHAR(26) NOT NULL,
    `player_id` CHAR(26) NOT NULL,
    `season_id` VARCHAR(32) NOT NULL,
    `realm_id` VARCHAR(32) NOT NULL DEFAULT 's1',
    `rating` INTEGER NOT NULL DEFAULT 1000,
    `merit` INTEGER NOT NULL DEFAULT 0,
    `wins` INTEGER NOT NULL DEFAULT 0,
    `losses` INTEGER NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `deleted_at` DATETIME(3) NULL,
    `created_by` VARCHAR(64) NULL,

    INDEX `idx_rating_rank`(`season_id`, `realm_id`, `rating` DESC),
    UNIQUE INDEX `uq_rating`(`season_id`, `realm_id`, `player_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `season_rank_snapshot` (
    `id` CHAR(26) NOT NULL,
    `season_id` VARCHAR(32) NOT NULL,
    `realm_id` VARCHAR(32) NOT NULL,
    `player_id` CHAR(26) NOT NULL,
    `rank` INTEGER NOT NULL,
    `rating` INTEGER NOT NULL,
    `reward_granted` BOOLEAN NOT NULL DEFAULT false,
    `frozen_at` DATETIME(3) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `deleted_at` DATETIME(3) NULL,
    `created_by` VARCHAR(64) NULL,

    UNIQUE INDEX `uq_season_rank`(`season_id`, `realm_id`, `rank`),
    UNIQUE INDEX `uq_season_reward`(`season_id`, `realm_id`, `player_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `codex_unlock` (
    `id` CHAR(26) NOT NULL,
    `player_id` CHAR(26) NOT NULL,
    `entry_id` VARCHAR(32) NOT NULL,
    `track` VARCHAR(16) NOT NULL,
    `unlocked_at` DATETIME(3) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `deleted_at` DATETIME(3) NULL,
    `created_by` VARCHAR(64) NULL,

    UNIQUE INDEX `uq_codex_unlock`(`player_id`, `entry_id`, `track`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `assistant_message` (
    `id` CHAR(26) NOT NULL,
    `player_id` CHAR(26) NOT NULL,
    `conversation_id` CHAR(26) NOT NULL,
    `role` VARCHAR(16) NOT NULL,
    `content` TEXT NOT NULL,
    `intent` VARCHAR(32) NULL,
    `content_version` VARCHAR(32) NULL,
    `degraded` BOOLEAN NOT NULL DEFAULT false,
    `latency_ms` INTEGER NULL,
    `cost_micros` INTEGER NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `deleted_at` DATETIME(3) NULL,
    `created_by` VARCHAR(64) NULL,

    INDEX `idx_asst_conv`(`conversation_id`, `created_at`),
    INDEX `idx_asst_player_time`(`player_id`, `created_at` DESC),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `assistant_usage` (
    `id` CHAR(26) NOT NULL,
    `player_id` CHAR(26) NOT NULL,
    `stat_date` DATE NOT NULL,
    `ask_count` INTEGER NOT NULL DEFAULT 0,
    `lineup_count` INTEGER NOT NULL DEFAULT 0,
    `cost_micros` INTEGER NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `deleted_at` DATETIME(3) NULL,
    `created_by` VARCHAR(64) NULL,

    UNIQUE INDEX `uq_usage`(`player_id`, `stat_date`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `outbox` (
    `id` CHAR(26) NOT NULL,
    `type` VARCHAR(64) NOT NULL,
    `schema_version` INTEGER NOT NULL DEFAULT 1,
    `aggregate_key` VARCHAR(64) NOT NULL,
    `payload` JSON NOT NULL,
    `trace_id` VARCHAR(64) NULL,
    `status` VARCHAR(16) NOT NULL DEFAULT 'pending',
    `attempts` INTEGER NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `deleted_at` DATETIME(3) NULL,
    `created_by` VARCHAR(64) NULL,

    INDEX `idx_outbox_status_created`(`status`, `created_at`),
    INDEX `uq_outbox_aggregate_type`(`aggregate_key`, `type`, `created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `player` ADD CONSTRAINT `player_account_id_fkey` FOREIGN KEY (`account_id`) REFERENCES `account`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `player_hero` ADD CONSTRAINT `player_hero_player_id_fkey` FOREIGN KEY (`player_id`) REFERENCES `player`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `formation` ADD CONSTRAINT `formation_player_id_fkey` FOREIGN KEY (`player_id`) REFERENCES `player`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `wallet` ADD CONSTRAINT `wallet_player_id_fkey` FOREIGN KEY (`player_id`) REFERENCES `player`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `asset_ledger` ADD CONSTRAINT `asset_ledger_player_id_fkey` FOREIGN KEY (`player_id`) REFERENCES `player`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `pity_state` ADD CONSTRAINT `pity_state_player_id_fkey` FOREIGN KEY (`player_id`) REFERENCES `player`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `stage_progress` ADD CONSTRAINT `stage_progress_player_id_fkey` FOREIGN KEY (`player_id`) REFERENCES `player`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `battle_session` ADD CONSTRAINT `battle_session_player_id_fkey` FOREIGN KEY (`player_id`) REFERENCES `player`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `battle_command` ADD CONSTRAINT `battle_command_battle_id_fkey` FOREIGN KEY (`battle_id`) REFERENCES `battle_session`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `battle_settlement` ADD CONSTRAINT `battle_settlement_battle_id_fkey` FOREIGN KEY (`battle_id`) REFERENCES `battle_session`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `arena_defense_snapshot` ADD CONSTRAINT `arena_defense_snapshot_player_id_fkey` FOREIGN KEY (`player_id`) REFERENCES `player`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `arena_rating` ADD CONSTRAINT `arena_rating_player_id_fkey` FOREIGN KEY (`player_id`) REFERENCES `player`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `codex_unlock` ADD CONSTRAINT `codex_unlock_player_id_fkey` FOREIGN KEY (`player_id`) REFERENCES `player`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `assistant_message` ADD CONSTRAINT `assistant_message_player_id_fkey` FOREIGN KEY (`player_id`) REFERENCES `player`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `assistant_usage` ADD CONSTRAINT `assistant_usage_player_id_fkey` FOREIGN KEY (`player_id`) REFERENCES `player`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- ==== 业务约束：枚举用 CHECK 而非原生 ENUM，余额与计数不得为负（docs/04 §1、HR-03）====
ALTER TABLE `account` ADD CONSTRAINT `chk_account_kind` CHECK (`kind` IN ('guest','bound'));
ALTER TABLE `player` ADD CONSTRAINT `chk_player_level` CHECK (`level` >= 1 AND `exp` >= 0);
ALTER TABLE `player_hero` ADD CONSTRAINT `chk_hero_level` CHECK (`level` >= 1);
ALTER TABLE `player_hero` ADD CONSTRAINT `chk_hero_star` CHECK (`star` BETWEEN 0 AND 5);
ALTER TABLE `player_hero` ADD CONSTRAINT `chk_hero_awaken` CHECK (`awaken` BETWEEN 0 AND 3);
ALTER TABLE `formation` ADD CONSTRAINT `chk_formation_index` CHECK (`index` BETWEEN 0 AND 4);
ALTER TABLE `wallet` ADD CONSTRAINT `chk_wallet_balance` CHECK (`balance` >= 0);
ALTER TABLE `asset_ledger` ADD CONSTRAINT `chk_ledger_reason` CHECK (`reason` IN ('battle_cost','gacha','first_clear','growth','refund'));
ALTER TABLE `pity_state` ADD CONSTRAINT `chk_pity_counter` CHECK (`counter` >= 0 AND `total` >= 0);
ALTER TABLE `stage_progress` ADD CONSTRAINT `chk_stage_stars` CHECK (`stars` BETWEEN 0 AND 3);
ALTER TABLE `battle_session` ADD CONSTRAINT `chk_battle_mode` CHECK (`mode` IN ('story','elite','arena','guide'));
ALTER TABLE `battle_session` ADD CONSTRAINT `chk_battle_status` CHECK (`status` IN ('active','result_pending','settled','expired'));
ALTER TABLE `battle_session` ADD CONSTRAINT `chk_battle_version` CHECK (`version` >= 0 AND `rng_cursor` >= 0);
ALTER TABLE `battle_command` ADD CONSTRAINT `chk_cmd_seq` CHECK (`seq` >= 0);
ALTER TABLE `battle_settlement` ADD CONSTRAINT `chk_settle_outcome` CHECK (`outcome` IN ('win','lose','draw'));
ALTER TABLE `battle_settlement` ADD CONSTRAINT `chk_settle_stars` CHECK (`stars` BETWEEN 0 AND 3);
ALTER TABLE `arena_rating` ADD CONSTRAINT `chk_rating_nonneg` CHECK (`rating` >= 0 AND `merit` >= 0 AND `wins` >= 0 AND `losses` >= 0);
ALTER TABLE `season_rank_snapshot` ADD CONSTRAINT `chk_season_rank` CHECK (`rank` >= 1);
ALTER TABLE `codex_unlock` ADD CONSTRAINT `chk_codex_track` CHECK (`track` IN ('historical','romance'));
ALTER TABLE `assistant_usage` ADD CONSTRAINT `chk_usage_nonneg` CHECK (`ask_count` >= 0 AND `lineup_count` >= 0 AND `cost_micros` >= 0);
ALTER TABLE `outbox` ADD CONSTRAINT `chk_outbox_status` CHECK (`status` IN ('pending','dispatched','failed'));

