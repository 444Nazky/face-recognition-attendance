<?php

namespace App\Database\Migrations;

use CodeIgniter\Database\Migration;

class CreatePhase2Schema extends Migration
{
    public function up()
    {
        $tables = [
            "CREATE TABLE IF NOT EXISTS departments (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                name VARCHAR(190) NOT NULL UNIQUE,
                created_at DATETIME NULL
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
            "CREATE TABLE IF NOT EXISTS admins (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                email VARCHAR(190) NOT NULL UNIQUE,
                password_hash VARCHAR(255) NOT NULL,
                role VARCHAR(32) NOT NULL,
                active TINYINT(1) NOT NULL DEFAULT 1,
                created_at DATETIME NOT NULL,
                updated_at DATETIME NOT NULL,
                last_login_at DATETIME NULL
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
            "CREATE TABLE IF NOT EXISTS admin_sessions (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                admin_id BIGINT UNSIGNED NOT NULL,
                token_hash CHAR(64) NOT NULL UNIQUE,
                csrf_token VARCHAR(128) NOT NULL,
                ip VARCHAR(64) NOT NULL DEFAULT '',
                user_agent VARCHAR(255) NOT NULL DEFAULT '',
                created_at DATETIME NOT NULL,
                last_seen_at DATETIME NOT NULL,
                expires_at DATETIME NOT NULL,
                INDEX idx_admin_sessions_admin (admin_id)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
            "CREATE TABLE IF NOT EXISTS audit_logs (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                actor_type VARCHAR(32) NOT NULL,
                actor_id VARCHAR(100) NOT NULL DEFAULT '',
                action VARCHAR(120) NOT NULL,
                target_type VARCHAR(64) NOT NULL DEFAULT '',
                target_id VARCHAR(120) NOT NULL DEFAULT '',
                details_json LONGTEXT NULL,
                ip VARCHAR(64) NOT NULL DEFAULT '',
                user_agent VARCHAR(255) NOT NULL DEFAULT '',
                created_at DATETIME NOT NULL,
                INDEX idx_audit_created (created_at)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
            "CREATE TABLE IF NOT EXISTS biometric_models (
                id VARCHAR(100) NOT NULL PRIMARY KEY,
                role VARCHAR(20) NOT NULL,
                display_name VARCHAR(190) NOT NULL,
                dimension INT NULL,
                license_status VARCHAR(80) NOT NULL DEFAULT 'unverified',
                production_enabled TINYINT(1) NOT NULL DEFAULT 0,
                notes VARCHAR(500) NOT NULL DEFAULT ''
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
            "CREATE TABLE IF NOT EXISTS employees (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                employee_id VARCHAR(64) NOT NULL UNIQUE,
                name VARCHAR(190) NOT NULL,
                nip VARCHAR(64) NOT NULL DEFAULT '',
                department_id BIGINT UNSIGNED NULL,
                department VARCHAR(190) NOT NULL DEFAULT '',
                position VARCHAR(190) NOT NULL DEFAULT '',
                active TINYINT(1) NOT NULL DEFAULT 1,
                enrollment_status VARCHAR(32) NOT NULL DEFAULT 'not_enrolled',
                current_template_version INT NOT NULL DEFAULT 0,
                created_at DATETIME NOT NULL,
                updated_at DATETIME NOT NULL,
                INDEX idx_employees_department (department_id)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
            "CREATE TABLE IF NOT EXISTS consent_records (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                employee_id BIGINT UNSIGNED NOT NULL,
                consent_version VARCHAR(80) NOT NULL,
                status VARCHAR(20) NOT NULL,
                granted_at DATETIME NOT NULL,
                withdrawn_at DATETIME NULL,
                recorded_by_admin_id BIGINT UNSIGNED NULL,
                notes VARCHAR(500) NOT NULL DEFAULT '',
                created_at DATETIME NOT NULL,
                INDEX idx_consent_employee (employee_id)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
            "CREATE TABLE IF NOT EXISTS enrollment_sessions (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                employee_id BIGINT UNSIGNED NOT NULL,
                created_by_admin_id BIGINT UNSIGNED NOT NULL,
                consent_record_id BIGINT UNSIGNED NOT NULL,
                model_id VARCHAR(100) NOT NULL,
                dimension INT NOT NULL,
                status VARCHAR(32) NOT NULL,
                review_notes VARCHAR(500) NOT NULL DEFAULT '',
                rejection_reason VARCHAR(500) NOT NULL DEFAULT '',
                created_at DATETIME NOT NULL,
                updated_at DATETIME NOT NULL,
                reviewed_by_admin_id BIGINT UNSIGNED NULL,
                reviewed_at DATETIME NULL,
                INDEX idx_enrollment_employee (employee_id)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
            "CREATE TABLE IF NOT EXISTS enrollment_captures (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                session_id BIGINT UNSIGNED NOT NULL,
                pose VARCHAR(16) NOT NULL,
                quality_score DOUBLE NOT NULL DEFAULT 0,
                passed TINYINT(1) NOT NULL DEFAULT 0,
                failure_reason VARCHAR(255) NOT NULL DEFAULT '',
                descriptor LONGTEXT NULL,
                captured_at DATETIME NOT NULL,
                UNIQUE KEY uniq_session_pose (session_id, pose)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
            "CREATE TABLE IF NOT EXISTS biometric_templates (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                employee_id BIGINT UNSIGNED NOT NULL,
                template_version INT NOT NULL,
                model_id VARCHAR(100) NOT NULL,
                dimension INT NOT NULL,
                embedding LONGTEXT NOT NULL,
                quality_score DOUBLE NOT NULL DEFAULT 0,
                status VARCHAR(20) NOT NULL,
                created_by_admin_id BIGINT UNSIGNED NULL,
                approved_by_admin_id BIGINT UNSIGNED NULL,
                consent_record_id BIGINT UNSIGNED NULL,
                created_at DATETIME NOT NULL,
                approved_at DATETIME NULL,
                revoked_at DATETIME NULL,
                revoke_reason VARCHAR(500) NOT NULL DEFAULT '',
                UNIQUE KEY uniq_employee_version (employee_id, template_version),
                INDEX idx_templates_status (employee_id, status)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
            "CREATE TABLE IF NOT EXISTS devices (
                id VARCHAR(80) NOT NULL PRIMARY KEY,
                name VARCHAR(120) NOT NULL,
                owner_type VARCHAR(16) NOT NULL,
                owner_label VARCHAR(120) NOT NULL DEFAULT '',
                public_key TEXT NOT NULL,
                key_algorithm VARCHAR(64) NOT NULL DEFAULT 'ECDSA_P256_SHA256',
                platform_info LONGTEXT NULL,
                app_version VARCHAR(40) NOT NULL DEFAULT '',
                status VARCHAR(24) NOT NULL,
                offline_ttl_hours DOUBLE NULL,
                registered_at DATETIME NOT NULL,
                approved_at DATETIME NULL,
                approved_by_admin_id BIGINT UNSIGNED NULL,
                revoked_at DATETIME NULL,
                revoked_by_admin_id BIGINT UNSIGNED NULL,
                revoke_reason VARCHAR(500) NOT NULL DEFAULT '',
                last_seen_at DATETIME NULL,
                last_sync_at DATETIME NULL
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
            "CREATE TABLE IF NOT EXISTS device_nonces (
                device_id VARCHAR(80) NOT NULL,
                nonce VARCHAR(128) NOT NULL,
                seen_at DATETIME NOT NULL,
                PRIMARY KEY (device_id, nonce)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
            "CREATE TABLE IF NOT EXISTS template_packages (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                package_version INT NOT NULL UNIQUE,
                kind VARCHAR(20) NOT NULL DEFAULT 'full',
                model_id VARCHAR(100) NOT NULL DEFAULT '',
                manifest_json LONGTEXT NOT NULL,
                signature TEXT NOT NULL,
                sign_algorithm VARCHAR(32) NOT NULL DEFAULT 'ed25519',
                created_by VARCHAR(120) NOT NULL DEFAULT 'system',
                created_at DATETIME NOT NULL
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
            "CREATE TABLE IF NOT EXISTS attendance_batches (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                batch_uuid VARCHAR(80) NOT NULL UNIQUE,
                device_id VARCHAR(80) NOT NULL,
                status VARCHAR(24) NOT NULL DEFAULT 'processed',
                event_count INT NOT NULL DEFAULT 0,
                ack_json LONGTEXT NOT NULL,
                received_at DATETIME NOT NULL
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
            "CREATE TABLE IF NOT EXISTS attendance_events (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                event_uuid VARCHAR(80) NOT NULL UNIQUE,
                batch_id BIGINT UNSIGNED NULL,
                device_id VARCHAR(80) NOT NULL,
                employee_id BIGINT UNSIGNED NOT NULL,
                employee_code VARCHAR(64) NOT NULL,
                type VARCHAR(8) NOT NULL,
                date DATE NOT NULL,
                event_at DATETIME NOT NULL,
                client_event_at DATETIME NOT NULL,
                match_score DOUBLE NULL,
                margin DOUBLE NULL,
                pad_score DOUBLE NULL,
                resolution_status VARCHAR(32) NOT NULL DEFAULT 'accepted',
                conflict_note VARCHAR(500) NOT NULL DEFAULT '',
                created_at DATETIME NOT NULL,
                INDEX idx_attendance_date (date),
                INDEX idx_attendance_employee (employee_id),
                INDEX idx_attendance_device (device_id)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
            "CREATE TABLE IF NOT EXISTS schedules (
                id VARCHAR(64) NOT NULL PRIMARY KEY,
                name VARCHAR(120) NOT NULL DEFAULT '',
                start_minute INT NOT NULL,
                end_minute INT NOT NULL,
                crosses_midnight TINYINT(1) NOT NULL DEFAULT 0,
                grace_in_minutes INT NOT NULL DEFAULT 15,
                grace_out_minutes INT NOT NULL DEFAULT 15,
                active TINYINT(1) NOT NULL DEFAULT 1,
                updated_at DATETIME NOT NULL
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
            "CREATE TABLE IF NOT EXISTS settings (
                `key` VARCHAR(100) NOT NULL PRIMARY KEY,
                value TEXT NOT NULL,
                updated_at DATETIME NOT NULL
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
        ];
        foreach ($tables as $sql) {
            $this->db->query($sql);
        }
        $now = date('Y-m-d H:i:s');
        $modelSeeds = [
            ['yunet-2023mar', 'detection', 'YuNet 2023Mar ONNX', null, 'mit-verified', 0, 'Phase 1 benchmark candidate; physical-device validation required'],
            ['auraface-v1-glintr100', 'embedding', 'AuraFace v1 glintr100 (experimental)', 512, 'apache-2.0-conditional', 0, 'Experimental candidate; large model; legal confirmation/physical validation pending'],
            ['minifasnet-v2', 'pad', 'MiniFASNetV2 (internal benchmark only)', null, 'legal-hold', 0, 'Commercial weight clearance unresolved (upstream issues #146/#150)'],
            ['experimental-browser-faceapi-128', 'embedding', 'Experimental Browser face-api 128-d', 128, 'experimental-unvalidated', 0, 'Phase 2 dev-only enrollment provider'],
        ];
        foreach ($modelSeeds as $m) {
            $this->db->query('INSERT IGNORE INTO biometric_models (id, role, display_name, dimension, license_status, production_enabled, notes) VALUES (?, ?, ?, ?, ?, ?, ?)', $m);
        }
        $this->db->query("INSERT IGNORE INTO settings (`key`, value, updated_at) VALUES ('offline_ttl_hours', '72', ?)", [$now]);
    }

    public function down()
    {
        foreach (['settings','schedules','attendance_events','attendance_batches','template_packages','device_nonces','devices','biometric_templates','enrollment_captures','enrollment_sessions','consent_records','employees','biometric_models','audit_logs','admin_sessions','admins','departments'] as $table) {
            $this->db->query("DROP TABLE IF EXISTS {$table}");
        }
    }
}
