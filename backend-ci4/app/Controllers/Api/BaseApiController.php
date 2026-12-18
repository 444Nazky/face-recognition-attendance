<?php

namespace App\Controllers\Api;

use App\Controllers\BaseController;
use App\Libraries\Rbac;
use CodeIgniter\HTTP\RequestInterface;
use CodeIgniter\HTTP\ResponseInterface;
use Config\Database;
use Psr\Log\LoggerInterface;

abstract class BaseApiController extends BaseController
{
    protected $db;
    protected ?array $admin = null;
    protected ?array $adminSession = null;
    protected ?array $device = null;

    public function initController(RequestInterface $request, ResponseInterface $response, LoggerInterface $logger)
    {
        parent::initController($request, $response, $logger);
        $this->db = Database::connect();
    }

    protected function now(): string { return gmdate('Y-m-d H:i:s'); }

    protected function iso(?string $dbDate): ?string
    {
        if (!$dbDate) return null;
        $ts = strtotime($dbDate . ' UTC');
        return $ts === false ? null : gmdate('Y-m-d\TH:i:s\Z', $ts);
    }

    protected function body(): array
    {
        try {
            $json = $this->request->getJSON(true);
            if (is_array($json)) return $json;
        } catch (\Throwable $e) { /* fall through */ }
        $post = $this->request->getPost();
        return is_array($post) ? $post : [];
    }

    protected function ok($data = [], int $status = 200): ResponseInterface
    {
        return $this->response->setStatusCode($status)->setJSON($data);
    }

    protected function fail(string $message, int $status = 422, array $extra = []): ResponseInterface
    {
        return $this->response->setStatusCode($status)->setJSON(array_merge(['error' => $message], $extra));
    }

    protected function cookieSecure(): bool
    {
        $env = $_ENV['ADMIN_COOKIE_SECURE'] ?? getenv('ADMIN_COOKIE_SECURE');
        if ($env !== false && $env !== null && $env !== '') return in_array(strtolower((string) $env), ['1', 'true', 'yes', 'on'], true);
        return defined('ENVIRONMENT') && ENVIRONMENT === 'production';
    }

    protected function setSessionCookie(string $token, int $ttlSeconds): void
    {
        $this->response->setCookie([
            'name' => 'absensi_admin_session', 'value' => $token, 'expire' => $ttlSeconds,
            'path' => '/api/admin', 'secure' => $this->cookieSecure(), 'httponly' => true, 'samesite' => 'Strict',
        ]);
    }

    protected function clearSessionCookie(): void
    {
        $this->response->setCookie([
            'name' => 'absensi_admin_session', 'value' => '', 'expire' => -3600,
            'path' => '/api/admin', 'secure' => $this->cookieSecure(), 'httponly' => true, 'samesite' => 'Strict',
        ]);
    }

    protected function audit(string $action, string $targetType = '', string $targetId = '', array $details = [], string $actorType = 'admin', string $actorId = ''): void
    {
        try {
            $this->db->query(
                'INSERT INTO audit_logs (actor_type, actor_id, action, target_type, target_id, details_json, ip, user_agent, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
                [
                    $actorType, $actorId, $action, $targetType, $targetId,
                    json_encode($details ?: new \stdClass()), $this->request->getIPAddress(),
                    substr((string) $this->request->getUserAgent(), 0, 255), $this->now(),
                ]
            );
        } catch (\Throwable $e) {
            log_message('error', 'audit failed: ' . $e->getMessage());
        }
    }

    protected function publicAdmin(array $admin): array
    {
        return [
            'id' => (int) $admin['id'], 'email' => $admin['email'], 'role' => $admin['role'],
            'permissions' => Rbac::permissionsForRole($admin['role']),
        ];
    }

    protected function guard(?string $permission = null, bool $csrf = true): ?ResponseInterface
    {
        $token = $this->request->getCookie('absensi_admin_session');
        if (!$token) return $this->fail('Autentikasi admin diperlukan', 401);
        $row = $this->db->query(
            'SELECT s.*, a.email, a.role, a.active AS admin_active, a.id AS admin_row_id FROM admin_sessions s JOIN admins a ON a.id = s.admin_id WHERE s.token_hash = ?',
            [hash('sha256', $token)]
        )->getRowArray();
        if (!$row) {
            $this->clearSessionCookie();
            return $this->fail('Sesi admin tidak valid', 401);
        }
        if (strtotime($row['expires_at'] . ' UTC') <= time()) {
            $this->db->query('DELETE FROM admin_sessions WHERE id = ?', [$row['id']]);
            $this->clearSessionCookie();
            return $this->fail('Sesi admin kedaluwarsa', 401);
        }
        if (!(int) $row['admin_active']) {
            $this->db->query('DELETE FROM admin_sessions WHERE id = ?', [$row['id']]);
            $this->clearSessionCookie();
            return $this->fail('Akun admin tidak aktif', 401);
        }
        $this->db->query('UPDATE admin_sessions SET last_seen_at = ? WHERE id = ?', [$this->now(), $row['id']]);
        $this->admin = ['id' => (int) $row['admin_row_id'], 'email' => $row['email'], 'role' => $row['role']];
        $this->adminSession = $row;
        if ($permission !== null && !Rbac::has($row['role'], $permission)) {
            $this->audit('admin.permission.denied', 'permission', $permission, ['role' => $row['role']], 'admin', (string) $row['admin_row_id']);
            return $this->fail('Akses ditolak untuk peran ini', 403);
        }
        $method = strtoupper($this->request->getMethod());
        if ($csrf && !in_array($method, ['GET', 'HEAD', 'OPTIONS'], true)) {
            $provided = (string) $this->request->getHeaderLine('X-CSRF-Token');
            $expected = (string) ($row['csrf_token'] ?? '');
            if ($provided === '' || $expected === '' || !hash_equals($expected, $provided)) {
                return $this->fail('CSRF token tidak valid', 403);
            }
        }
        return null;
    }

    protected function normalizePublicKey(string $raw): string
    {
        $raw = trim($raw);
        if ($raw === '') throw new \InvalidArgumentException('publicKey wajib diisi');
        if (str_contains($raw, 'BEGIN PUBLIC KEY')) return $raw;
        $der = base64_decode($raw, true);
        if ($der === false) throw new \InvalidArgumentException('publicKey base64 tidak valid');
        $pem = "-----BEGIN PUBLIC KEY-----\n" . chunk_split(base64_encode($der), 64, "\n") . "-----END PUBLIC KEY-----\n";
        return $pem;
    }

    protected function requireDevice(): ?ResponseInterface
    {
        try {
            $deviceId = trim((string) $this->request->getHeaderLine('X-Device-Id'));
            $timestamp = trim((string) $this->request->getHeaderLine('X-Device-Timestamp'));
            $nonce = trim((string) $this->request->getHeaderLine('X-Device-Nonce'));
            $signature = trim((string) $this->request->getHeaderLine('X-Device-Signature'));
            if ($deviceId === '' || $timestamp === '' || $nonce === '' || $signature === '') {
                return $this->fail('Header autentikasi perangkat tidak lengkap', 401);
            }
            if (!is_numeric($timestamp) || abs((time() * 1000) - (float) $timestamp) > 300000) {
                return $this->fail('Timestamp perangkat di luar jendela yang diizinkan', 401);
            }
            if (strlen($nonce) < 8 || strlen($nonce) > 128) return $this->fail('Nonce perangkat tidak valid', 401);
            $device = $this->db->query('SELECT * FROM devices WHERE id = ?', [$deviceId])->getRowArray();
            if (!$device) return $this->fail('Perangkat tidak terdaftar', 401);
            if ($device['status'] === 'revoked') {
                $this->audit('device.request.revoked', 'device', $deviceId, [], 'device', $deviceId);
                return $this->fail('device_revoked', 403);
            }
            if ($device['status'] !== 'approved') return $this->fail('device_pending_approval', 403);
            $uri = $this->request->getUri();
            $path = '/' . ltrim($this->request->getPath(), '/');
            $path = preg_replace('#^/index\.php(?=/)#', '', $path);
            $qs = $_SERVER['QUERY_STRING'] ?? $uri->getQuery();
            if ($qs !== '') $path .= '?' . ltrim($qs, '?');
            $rawBody = (string) $this->request->getBody();
            $canonical = implode("\n", [
                strtoupper($this->request->getMethod()), $path, $timestamp, $nonce, hash('sha256', $rawBody),
            ]);
            $pubKey = openssl_pkey_get_public($device['public_key']);
            if ($pubKey === false) return $this->fail('Public key perangkat tidak valid', 401);
            $sig = base64_decode($signature, true);
            if ($sig === false || openssl_verify($canonical, $sig, $pubKey, OPENSSL_ALGO_SHA256) !== 1) {
                return $this->fail('Signature perangkat tidak valid', 401);
            }
            $existing = $this->db->query('SELECT device_id FROM device_nonces WHERE device_id = ? AND nonce = ?', [$deviceId, $nonce])->getRowArray();
            if ($existing) return $this->fail('Nonce replay terdeteksi', 401);
            $this->db->query('INSERT INTO device_nonces (device_id, nonce, seen_at) VALUES (?, ?, ?)', [$deviceId, $nonce, $this->now()]);
            $this->db->query('DELETE FROM device_nonces WHERE seen_at < ?', [gmdate('Y-m-d H:i:s', time() - 600)]);
            $this->db->query('UPDATE devices SET last_seen_at = ? WHERE id = ?', [$this->now(), $deviceId]);
            $this->device = $device;
            return null;
        } catch (\Throwable $e) {
            return $this->fail($e->getMessage() ?: 'Autentikasi perangkat gagal', 401);
        }
    }

    protected function employeePublic(array $row): array
    {
        return [
            'id' => (int) $row['id'],
            'employeeId' => $row['employee_id'],
            'name' => $row['name'],
            'nip' => $row['nip'] ?? '',
            'department' => $row['department'] ?? '',
            'departmentId' => $row['department_id'] !== null ? (int) $row['department_id'] : null,
            'position' => $row['position'] ?? '',
            'active' => (bool) $row['active'],
            'enrollmentStatus' => $row['enrollment_status'] ?? 'not_enrolled',
            'currentTemplateVersion' => (int) ($row['current_template_version'] ?? 0),
            'hasFace' => ((int) ($row['current_template_version'] ?? 0)) > 0,
            'templateVersion' => (int) ($row['current_template_version'] ?? 0),
            'createdAt' => $this->iso($row['created_at']),
            'updatedAt' => $this->iso($row['updated_at']),
        ];
    }

    protected function capturePublic(array $row): array
    {
        return [
            'pose' => $row['pose'], 'qualityScore' => (float) $row['quality_score'], 'passed' => (bool) $row['passed'],
            'failureReason' => $row['failure_reason'] ?? '', 'hasDescriptor' => $row['descriptor'] !== null && $row['descriptor'] !== '',
            'capturedAt' => $this->iso($row['captured_at']),
        ];
    }

    protected function enrollmentPublic(array $row): array
    {
        $captures = $this->db->query(
            "SELECT * FROM enrollment_captures WHERE session_id = ? ORDER BY FIELD(pose, 'front', 'left', 'right')",
            [$row['id']]
        )->getResultArray();
        return [
            'id' => (int) $row['id'], 'employeeId' => (int) $row['employee_id'], 'createdByAdminId' => (int) $row['created_by_admin_id'],
            'consentRecordId' => (int) $row['consent_record_id'], 'modelId' => $row['model_id'], 'dimension' => (int) $row['dimension'],
            'status' => $row['status'], 'reviewNotes' => $row['review_notes'] ?? '', 'rejectionReason' => $row['rejection_reason'] ?? '',
            'createdAt' => $this->iso($row['created_at']), 'updatedAt' => $this->iso($row['updated_at']),
            'reviewedByAdminId' => $row['reviewed_by_admin_id'] !== null ? (int) $row['reviewed_by_admin_id'] : null,
            'reviewedAt' => $this->iso($row['reviewed_at']),
            'captures' => array_map(fn($c) => $this->capturePublic($c), $captures),
        ];
    }
}
