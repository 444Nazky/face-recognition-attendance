<?php

namespace App\Controllers\Api;

use App\Libraries\Rbac;

class AdminAuthController extends BaseApiController
{
    private function ttlSeconds(): int
    {
        $raw = $_ENV['ADMIN_SESSION_TTL_SECONDS'] ?? getenv('ADMIN_SESSION_TTL_SECONDS');
        $n = (int) ($raw ?: 3600);
        return max(5, $n);
    }

    public function login()
    {
        $body = $this->body();
        $email = strtolower(trim((string) ($body['email'] ?? '')));
        $password = (string) ($body['password'] ?? '');
        $admin = $this->db->query('SELECT * FROM admins WHERE email = ?', [$email])->getRowArray();
        if (!$admin || !(int) $admin['active'] || !password_verify($password, $admin['password_hash'])) {
            $this->audit('admin.login.failed', 'admin', $email, [], 'admin', '');
            return $this->fail('Email atau password salah', 401);
        }
        $token = bin2hex(random_bytes(32));
        $csrf = bin2hex(random_bytes(24));
        $ttl = $this->ttlSeconds();
        $now = time();
        $this->db->query(
            'INSERT INTO admin_sessions (admin_id, token_hash, csrf_token, ip, user_agent, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
            [$admin['id'], hash('sha256', $token), $csrf, $this->request->getIPAddress(), substr((string) $this->request->getUserAgent(), 0, 255), $this->now(), $this->now(), gmdate('Y-m-d H:i:s', $now + $ttl)]
        );
        $this->db->query('UPDATE admins SET last_login_at = ? WHERE id = ?', [$this->now(), $admin['id']]);
        $this->setSessionCookie($token, $ttl);
        $this->audit('admin.login.success', 'admin', $admin['email'], [], 'admin', (string) $admin['id']);
        return $this->ok([
            'admin' => $this->publicAdmin($admin),
            'csrfToken' => $csrf,
            'expiresAt' => gmdate('Y-m-d\TH:i:s\Z', $now + $ttl),
        ]);
    }

    public function logout()
    {
        if ($resp = $this->guard(null, true)) return $resp;
        $this->db->query('DELETE FROM admin_sessions WHERE id = ?', [$this->adminSession['id']]);
        $this->clearSessionCookie();
        $this->audit('admin.logout', 'admin', $this->admin['email'], [], 'admin', (string) $this->admin['id']);
        return $this->ok(['ok' => true]);
    }

    public function session()
    {
        if ($resp = $this->guard(null, false)) return $resp;
        return $this->ok([
            'admin' => $this->publicAdmin($this->admin),
            'csrfToken' => $this->adminSession['csrf_token'],
            'expiresAt' => $this->iso($this->adminSession['expires_at']),
        ]);
    }
}
