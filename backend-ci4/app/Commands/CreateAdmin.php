<?php

namespace App\Commands;

use CodeIgniter\CLI\BaseCommand;
use CodeIgniter\CLI\CLI;
use Config\Database;

class CreateAdmin extends BaseCommand
{
    protected $group = 'Absensi';
    protected $name = 'admin:create';
    protected $description = 'Create or update an admin user. Env: ADMIN_EMAIL, ADMIN_PASSWORD, ADMIN_ROLE (default super_admin), ADMIN_RESET=true';

    public function run(array $params)
    {
        $email = strtolower(trim((string) (getenv('ADMIN_EMAIL') ?: ($_ENV['ADMIN_EMAIL'] ?? ''))));
        $password = (string) (getenv('ADMIN_PASSWORD') ?: ($_ENV['ADMIN_PASSWORD'] ?? ''));
        $role = (string) (getenv('ADMIN_ROLE') ?: ($_ENV['ADMIN_ROLE'] ?? 'super_admin'));
        $reset = in_array(strtolower((string) (getenv('ADMIN_RESET') ?: '')), ['1', 'true', 'yes'], true);
        if (!$email || !filter_var($email, FILTER_VALIDATE_EMAIL)) { CLI::error('ADMIN_EMAIL tidak valid'); return EXIT_ERROR; }
        if (!in_array($role, ['super_admin', 'operator', 'auditor'], true)) { CLI::error('ADMIN_ROLE tidak valid'); return EXIT_ERROR; }
        if ($password !== '' && strlen($password) < 8) { CLI::error('ADMIN_PASSWORD minimal 8 karakter'); return EXIT_ERROR; }
        $db = Database::connect();
        $existing = $db->query('SELECT * FROM admins WHERE email = ?', [$email])->getRowArray();
        $now = gmdate('Y-m-d H:i:s');
        if ($existing) {
            if ($reset && $password !== '') {
                $db->query('UPDATE admins SET password_hash = ?, role = ?, updated_at = ? WHERE id = ?', [password_hash($password, PASSWORD_DEFAULT), $role, $now, $existing['id']]);
            } else {
                $db->query('UPDATE admins SET role = ?, updated_at = ? WHERE id = ?', [$role, $now, $existing['id']]);
            }
        } else {
            if ($password === '') { CLI::error('ADMIN_PASSWORD wajib diisi untuk admin baru'); return EXIT_ERROR; }
            $db->query('INSERT INTO admins (email, password_hash, role, active, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)', [$email, password_hash($password, PASSWORD_DEFAULT), $role, $now, $now]);
        }
        CLI::write('Admin OK: ' . $email . ' (' . $role . ')');
        return EXIT_SUCCESS;
    }
}
