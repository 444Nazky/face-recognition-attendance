<?php

namespace App\Libraries;

class Rbac
{
    public const ROLE_PERMISSIONS = [
        'super_admin' => [
            'employees.read', 'employees.write',
            'enrollment.read', 'enrollment.write', 'enrollment.approve',
            'devices.read', 'devices.manage',
            'attendance.read', 'audit.read', 'settings.manage',
            'templates.revoke', 'template_packages.read', 'admins.manage',
        ],
        'operator' => [
            'employees.read', 'employees.write',
            'enrollment.read', 'enrollment.write', 'enrollment.approve',
        ],
        'auditor' => [
            'employees.read', 'enrollment.read', 'devices.read',
            'attendance.read', 'audit.read', 'template_packages.read',
        ],
    ];

    public static function permissionsForRole(string $role): array
    {
        return self::ROLE_PERMISSIONS[$role] ?? [];
    }

    public static function has(string $role, string $permission): bool
    {
        return in_array($permission, self::ROLE_PERMISSIONS[$role] ?? [], true);
    }
}
