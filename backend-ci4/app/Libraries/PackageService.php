<?php

namespace App\Libraries;

use Config\Database;

class PackageService
{
    private $db;
    private string $keyFile;

    public function __construct()
    {
        $this->db = Database::connect();
        $this->keyFile = WRITEPATH . 'keys' . DIRECTORY_SEPARATOR . 'template-package-ed25519.pem';
    }

    private function ensureKey(): array
    {
        $dir = dirname($this->keyFile);
        if (!is_dir($dir)) {
            @mkdir($dir, 0700, true);
        }
        if (!file_exists($this->keyFile)) {
            $key = openssl_pkey_new(['private_key_type' => OPENSSL_KEYTYPE_ED25519]);
            if ($key === false) {
                throw new \RuntimeException('Gagal membuat signing key Ed25519');
            }
            openssl_pkey_export($key, $pem);
            file_put_contents($this->keyFile, $pem, LOCK_EX);
            @chmod($this->keyFile, 0600);
        }
        $key = openssl_pkey_get_private(file_get_contents($this->keyFile));
        $details = openssl_pkey_get_details($key);
        return [$key, $details['key']];
    }

    public function publicKeyPem(): string
    {
        [, $pub] = $this->ensureKey();
        return $pub;
    }

    public function sign(string $manifestJson): array
    {
        [$key, $pub] = $this->ensureKey();
        $sig = '';
        if (!openssl_sign($manifestJson, $sig, $key, 0)) {
            throw new \RuntimeException('Gagal menandatangani template package');
        }
        return ['signature' => base64_encode($sig), 'publicKeyPem' => $pub, 'signAlgorithm' => 'ed25519'];
    }

    public function verify(string $manifestJson, string $signatureBase64, string $publicKeyPem): bool
    {
        return openssl_verify($manifestJson, base64_decode($signatureBase64), $publicKeyPem, 0) === 1;
    }

    public function getSetting(string $key, ?string $default = null): ?string
    {
        $row = $this->db->query('SELECT value FROM settings WHERE `key` = ?', [$key])->getRowArray();
        return $row ? $row['value'] : $default;
    }

    public function setSetting(string $key, string $value): void
    {
        $now = gmdate('Y-m-d H:i:s');
        $exists = $this->db->query('SELECT `key` FROM settings WHERE `key` = ?', [$key])->getRowArray();
        if ($exists) {
            $this->db->query('UPDATE settings SET value = ?, updated_at = ? WHERE `key` = ?', [$value, $now, $key]);
        } else {
            $this->db->query('INSERT INTO settings (`key`, value, updated_at) VALUES (?, ?, ?)', [$key, $value, $now]);
        }
    }

    public function offlineTtlHours(?array $device = null): float
    {
        $raw = $device['offline_ttl_hours'] ?? null;
        if ($raw === null || $raw === '') {
            $raw = $this->getSetting('offline_ttl_hours', '72');
        }
        $n = (float) $raw;
        return $n > 0 ? $n : 72.0;
    }

    public function buildSnapshotManifest(int $version): array
    {
        $models = $this->db->query('SELECT * FROM biometric_models ORDER BY id')->getResultArray();
        $employees = $this->db->query('SELECT * FROM employees ORDER BY id')->getResultArray();
        $templates = $this->db->query(
            "SELECT t.*, e.employee_id AS employee_code FROM biometric_templates t JOIN employees e ON e.id = t.employee_id WHERE t.status = 'approved' AND e.active = 1 ORDER BY t.id"
        )->getResultArray();
        $revoked = $this->db->query(
            "SELECT t.*, e.employee_id AS employee_code FROM biometric_templates t LEFT JOIN employees e ON e.id = t.employee_id WHERE t.status = 'revoked' ORDER BY t.revoked_at"
        )->getResultArray();
        $mapEmployee = fn($e) => [
            'id' => (int) $e['id'],
            'employeeId' => $e['employee_id'],
            'name' => $e['name'],
            'department' => $e['department'] ?? '',
            'active' => (bool) $e['active'],
            'enrollmentStatus' => $e['enrollment_status'],
            'currentTemplateVersion' => (int) $e['current_template_version'],
            'updatedAt' => $e['updated_at'],
        ];
        $mapTemplate = function ($t) {
            $emb = json_decode($t['embedding'], true);
            return [
                'templateId' => (int) $t['id'],
                'employeeId' => (int) $t['employee_id'],
                'employeeCode' => $t['employee_code'] ?? '',
                'templateVersion' => (int) $t['template_version'],
                'modelId' => $t['model_id'],
                'dimension' => (int) $t['dimension'],
                'embeddings' => is_array($emb) ? $emb : [],
                'qualityScore' => (float) $t['quality_score'],
                'approvedAt' => $t['approved_at'],
            ];
        };
        return [
            'schema' => 1,
            'packageVersion' => $version,
            'generatedAt' => gmdate('Y-m-d\TH:i:s\Z'),
            'modelRegistry' => array_map(fn($m) => [
                'id' => $m['id'], 'role' => $m['role'], 'displayName' => $m['display_name'],
                'dimension' => $m['dimension'] !== null ? (int) $m['dimension'] : null,
                'licenseStatus' => $m['license_status'], 'productionEnabled' => (bool) $m['production_enabled'],
            ], $models),
            'employees' => array_map($mapEmployee, $employees),
            'templates' => array_map($mapTemplate, $templates),
            'tombstones' => array_map(fn($t) => [
                'templateId' => (int) $t['id'], 'employeeId' => (int) $t['employee_id'],
                'employeeCode' => $t['employee_code'] ?? '', 'templateVersion' => (int) $t['template_version'],
                'revokedAt' => $t['revoked_at'], 'reason' => $t['revoke_reason'] ?? '',
            ], $revoked),
        ];
    }

    public function buildNewPackage(string $actor = 'system'): array
    {
        $current = (int) ($this->getSetting('template_package_version', '0') ?? 0);
        $max = (int) ($this->db->query('SELECT COALESCE(MAX(package_version), 0) AS v FROM template_packages')->getRowArray()['v'] ?? 0);
        $next = max($current, $max) + 1;
        $manifest = $this->buildSnapshotManifest($next);
        return $this->storePackage($manifest, $actor);
    }

    private function storePackage(array $manifest, string $actor): array
    {
        $json = json_encode($manifest, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
        $signed = $this->sign($json);
        $this->db->query(
            'INSERT INTO template_packages (package_version, kind, model_id, manifest_json, signature, sign_algorithm, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
            [$manifest['packageVersion'], 'full', 'multi', $json, $signed['signature'], $signed['signAlgorithm'], $actor, gmdate('Y-m-d H:i:s')]
        );
        $this->setSetting('template_package_version', (string) $manifest['packageVersion']);
        return [
            'packageVersion' => $manifest['packageVersion'],
            'manifest' => $manifest,
            'manifestJson' => $json,
            'signature' => $signed['signature'],
            'signAlgorithm' => $signed['signAlgorithm'],
            'publicKeyPem' => $signed['publicKeyPem'],
        ];
    }

    public function ensureLatestPackage(string $actor = 'system'): array
    {
        $row = $this->db->query('SELECT * FROM template_packages ORDER BY package_version DESC LIMIT 1')->getRowArray();
        if (!$row) {
            return $this->buildNewPackage($actor);
        }
        return [
            'packageVersion' => (int) $row['package_version'],
            'kind' => $row['kind'],
            'manifest' => json_decode($row['manifest_json'], true),
            'manifestJson' => $row['manifest_json'],
            'signature' => $row['signature'],
            'signAlgorithm' => $row['sign_algorithm'],
            'publicKeyPem' => $this->publicKeyPem(),
        ];
    }

    public function getPackageSince(?int $since, string $actor = 'system'): array
    {
        $latest = $this->ensureLatestPackage($actor);
        if (!$since) {
            return array_merge(['upToDate' => false, 'fullSnapshot' => true], $latest);
        }
        if ($since >= $latest['packageVersion']) {
            return ['upToDate' => true, 'packageVersion' => $latest['packageVersion']];
        }
        $old = $this->db->query('SELECT * FROM template_packages WHERE package_version = ?', [$since])->getRowArray();
        if (!$old) {
            return array_merge(['upToDate' => false, 'fullSnapshot' => true], $latest);
        }
        $oldManifest = json_decode($old['manifest_json'], true);
        $oldEmployees = [];
        foreach ($oldManifest['employees'] ?? [] as $e) {
            $oldEmployees[$e['id']] = $e;
        }
        $oldTemplates = [];
        foreach ($oldManifest['templates'] ?? [] as $t) {
            $oldTemplates[$t['templateId']] = $t;
        }
        $changedEmployees = array_values(array_filter($latest['manifest']['employees'], fn($e) => json_encode($oldEmployees[$e['id']] ?? null) !== json_encode($e)));
        $changedTemplates = array_values(array_filter($latest['manifest']['templates'], fn($t) => json_encode($oldTemplates[$t['templateId']] ?? null) !== json_encode($t)));
        $delta = [
            'schema' => 1, 'packageVersion' => $latest['packageVersion'], 'baseVersion' => $since, 'kind' => 'delta',
            'generatedAt' => gmdate('Y-m-d\TH:i:s\Z'), 'modelRegistry' => $latest['manifest']['modelRegistry'],
            'employees' => $changedEmployees, 'templates' => $changedTemplates, 'tombstones' => $latest['manifest']['tombstones'],
        ];
        $json = json_encode($delta, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
        $signed = $this->sign($json);
        return [
            'upToDate' => false, 'fullSnapshot' => false, 'packageVersion' => $latest['packageVersion'], 'kind' => 'delta',
            'manifest' => $delta, 'manifestJson' => $json, 'signature' => $signed['signature'],
            'signAlgorithm' => $signed['signAlgorithm'], 'publicKeyPem' => $signed['publicKeyPem'],
        ];
    }

    public function touch(string $actor = 'system'): ?array
    {
        try { return $this->buildNewPackage($actor); } catch (\Throwable $e) { log_message('error', $e->getMessage()); return null; }
    }
}
