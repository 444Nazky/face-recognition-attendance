export const ROLE_PERMISSIONS = Object.freeze({
  super_admin: Object.freeze([
    'employees.read', 'employees.write',
    'enrollment.read', 'enrollment.write', 'enrollment.approve',
    'devices.read', 'devices.manage',
    'attendance.read', 'audit.read', 'settings.manage',
    'templates.revoke', 'template_packages.read',
    'admins.manage'
  ]),
  operator: Object.freeze([
    'employees.read', 'employees.write',
    'enrollment.read', 'enrollment.write', 'enrollment.approve'
  ]),
  auditor: Object.freeze([
    'employees.read', 'enrollment.read', 'devices.read',
    'attendance.read', 'audit.read', 'template_packages.read'
  ]),
});

export function permissionsForRole(role) {
  return ROLE_PERMISSIONS[role] ? [...ROLE_PERMISSIONS[role]] : [];
}

export function roleHasPermission(role, permission) {
  return (ROLE_PERMISSIONS[role] || []).includes(permission);
}
