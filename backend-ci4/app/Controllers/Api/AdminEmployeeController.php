<?php

namespace App\Controllers\Api;

use App\Libraries\PackageService;

class AdminEmployeeController extends BaseApiController
{
    public function departments()
    {
        if ($resp = $this->guard('employees.read')) return $resp;
        $rows = $this->db->query('SELECT id, name, created_at AS createdAt FROM departments ORDER BY name')->getResultArray();
        return $this->ok(['departments' => $rows]);
    }

    public function createDepartment()
    {
        if ($resp = $this->guard('employees.write')) return $resp;
        $body = $this->body();
        $name = trim((string) ($body['name'] ?? ''));
        if ($name === '') return $this->fail('Nama departemen wajib diisi');
        $existing = $this->db->query('SELECT * FROM departments WHERE LOWER(name) = LOWER(?)', [$name])->getRowArray();
        if ($existing) return $this->ok(['department' => ['id' => (int) $existing['id'], 'name' => $existing['name'], 'createdAt' => $existing['created_at']]]);
        $this->db->query('INSERT INTO departments (name, created_at) VALUES (?, ?)', [$name, $this->now()]);
        $id = $this->db->insertID();
        $this->audit('department.create', 'department', (string) $id, ['name' => $name]);
        return $this->ok(['department' => ['id' => (int) $id, 'name' => $name, 'createdAt' => $this->now()]], 201);
    }

    private function resolveDepartment(array $body, ?array $current = null): array
    {
        $name = $current['department'] ?? '';
        $id = $current['department_id'] ?? null;
        if (array_key_exists('departmentId', $body) && $body['departmentId'] !== null && $body['departmentId'] !== '') {
            $deptId = (int) $body['departmentId'];
            $dept = $this->db->query('SELECT * FROM departments WHERE id = ?', [$deptId])->getRowArray();
            if (!$dept) throw new \RuntimeException('Departemen tidak ditemukan');
            return [$dept['name'], (int) $dept['id']];
        }
        if (array_key_exists('department', $body)) {
            $name = trim((string) ($body['department'] ?? ''));
            if ($name !== '') {
                $dept = $this->db->query('SELECT * FROM departments WHERE LOWER(name) = LOWER(?)', [$name])->getRowArray();
                if (!$dept) {
                    $this->db->query('INSERT INTO departments (name, created_at) VALUES (?, ?)', [$name, $this->now()]);
                    $id = (int) $this->db->insertID();
                } else {
                    $name = $dept['name'];
                    $id = (int) $dept['id'];
                }
            } else {
                $id = null;
            }
        }
        return [$name, $id];
    }

    public function index()
    {
        if ($resp = $this->guard('employees.read')) return $resp;
        $q = strtolower(trim((string) ($this->request->getGet('search') ?? '')));
        $rows = $this->db->query('SELECT * FROM employees ORDER BY id DESC')->getResultArray();
        if ($q !== '') {
            $rows = array_values(array_filter($rows, function ($r) use ($q) {
                foreach (['name', 'employee_id', 'nip', 'department', 'position'] as $f) {
                    if (str_contains(strtolower((string) ($r[$f] ?? '')), $q)) return true;
                }
                return false;
            }));
        }
        return $this->ok(['employees' => array_map(fn($r) => $this->employeePublic($r), $rows)]);
    }

    public function show($id = null)
    {
        if ($resp = $this->guard('employees.read')) return $resp;
        $row = $this->db->query('SELECT * FROM employees WHERE id = ?', [(int) $id])->getRowArray();
        if (!$row) return $this->fail('Karyawan tidak ditemukan', 404);
        return $this->ok(['employee' => $this->employeePublic($row)]);
    }

    public function create()
    {
        if ($resp = $this->guard('employees.write')) return $resp;
        $body = $this->body();
        $name = trim((string) ($body['name'] ?? ''));
        if ($name === '') return $this->fail('Nama karyawan wajib diisi');
        $employeeId = trim((string) ($body['employeeId'] ?? ''));
        if ($employeeId === '') $employeeId = 'EMP-' . strtoupper(bin2hex(random_bytes(3)));
        if (!preg_match('/^[A-Za-z0-9_.-]{2,40}$/', $employeeId)) return $this->fail('Employee ID tidak valid');
        if ($this->db->query('SELECT id FROM employees WHERE employee_id = ?', [$employeeId])->getRowArray()) return $this->fail('Employee ID sudah dipakai', 409);
        try { [$deptName, $deptId] = $this->resolveDepartment($body); } catch (\Throwable $e) { return $this->fail($e->getMessage(), 404); }
        $now = $this->now();
        $active = ($body['active'] ?? true) === false ? 0 : 1;
        $this->db->query(
            'INSERT INTO employees (employee_id, name, nip, department_id, department, position, active, enrollment_status, current_template_version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)',
            [$employeeId, $name, trim((string) ($body['nip'] ?? '')), $deptId, $deptName, trim((string) ($body['position'] ?? '')), $active, 'not_enrolled', $now, $now]
        );
        $id = $this->db->insertID();
        $row = $this->db->query('SELECT * FROM employees WHERE id = ?', [$id])->getRowArray();
        $this->audit('employee.create', 'employee', (string) $id, ['employeeId' => $employeeId]);
        return $this->ok(['employee' => $this->employeePublic($row)], 201);
    }

    public function update($id = null)
    {
        if ($resp = $this->guard('employees.write')) return $resp;
        $id = (int) $id;
        $row = $this->db->query('SELECT * FROM employees WHERE id = ?', [$id])->getRowArray();
        if (!$row) return $this->fail('Karyawan tidak ditemukan', 404);
        $body = $this->body();
        $name = array_key_exists('name', $body) ? trim((string) $body['name']) : $row['name'];
        if ($name === '') return $this->fail('Nama karyawan wajib diisi');
        $employeeId = array_key_exists('employeeId', $body) ? trim((string) $body['employeeId']) : $row['employee_id'];
        if (!preg_match('/^[A-Za-z0-9_.-]{2,40}$/', $employeeId)) return $this->fail('Employee ID tidak valid');
        $dup = $this->db->query('SELECT id FROM employees WHERE employee_id = ? AND id != ?', [$employeeId, $id])->getRowArray();
        if ($dup) return $this->fail('Employee ID sudah dipakai', 409);
        try { [$deptName, $deptId] = $this->resolveDepartment($body, $row); } catch (\Throwable $e) { return $this->fail($e->getMessage(), 404); }
        $active = array_key_exists('active', $body) ? ((bool) $body['active'] ? 1 : 0) : (int) $row['active'];
        $nip = array_key_exists('nip', $body) ? trim((string) $body['nip']) : $row['nip'];
        $position = array_key_exists('position', $body) ? trim((string) $body['position']) : $row['position'];
        $this->db->query('UPDATE employees SET name = ?, employee_id = ?, nip = ?, department_id = ?, department = ?, position = ?, active = ?, updated_at = ? WHERE id = ?',
            [$name, $employeeId, $nip, $deptId, $deptName, $position, $active, $this->now(), $id]);
        if ($active !== (int) $row['active']) {
            $this->audit($active ? 'employee.activate' : 'employee.deactivate', 'employee', (string) $id, ['previous' => (bool) $row['active'], 'next' => (bool) $active]);
            (new PackageService())->touch('admin:' . $this->admin['id']);
        }
        $updated = $this->db->query('SELECT * FROM employees WHERE id = ?', [$id])->getRowArray();
        return $this->ok(['employee' => $this->employeePublic($updated)]);
    }

    public function history($id = null)
    {
        if ($resp = $this->guard('enrollment.read')) return $resp;
        $id = (int) $id;
        if (!$this->db->query('SELECT id FROM employees WHERE id = ?', [$id])->getRowArray()) return $this->fail('Karyawan tidak ditemukan', 404);
        $consents = $this->db->query('SELECT * FROM consent_records WHERE employee_id = ? ORDER BY id DESC', [$id])->getResultArray();
        $sessions = $this->db->query('SELECT * FROM enrollment_sessions WHERE employee_id = ? ORDER BY id DESC', [$id])->getResultArray();
        $templates = $this->db->query('SELECT id, employee_id, template_version, model_id, dimension, quality_score, status, created_at, approved_at, revoked_at, revoke_reason FROM biometric_templates WHERE employee_id = ? ORDER BY template_version DESC', [$id])->getResultArray();
        return $this->ok([
            'consentRecords' => array_map(fn($c) => ['id' => (int) $c['id'], 'consentVersion' => $c['consent_version'], 'status' => $c['status'], 'grantedAt' => $this->iso($c['granted_at']), 'withdrawnAt' => $this->iso($c['withdrawn_at']), 'recordedByAdminId' => $c['recorded_by_admin_id'] !== null ? (int) $c['recorded_by_admin_id'] : null, 'notes' => $c['notes']], $consents),
            'enrollmentSessions' => array_map(fn($s) => ['id' => (int) $s['id'], 'status' => $s['status'], 'modelId' => $s['model_id'], 'dimension' => (int) $s['dimension'], 'createdAt' => $this->iso($s['created_at']), 'reviewedAt' => $this->iso($s['reviewed_at']), 'rejectionReason' => $s['rejection_reason']], $sessions),
            'templates' => array_map(fn($t) => ['id' => (int) $t['id'], 'templateVersion' => (int) $t['template_version'], 'modelId' => $t['model_id'], 'dimension' => (int) $t['dimension'], 'qualityScore' => (float) $t['quality_score'], 'status' => $t['status'], 'createdAt' => $this->iso($t['created_at']), 'approvedAt' => $this->iso($t['approved_at']), 'revokedAt' => $this->iso($t['revoked_at']), 'revokeReason' => $t['revoke_reason']], $templates),
        ]);
    }

    public function grantConsent($id = null)
    {
        if ($resp = $this->guard('enrollment.write')) return $resp;
        $id = (int) $id;
        if (!$this->db->query('SELECT id FROM employees WHERE id = ?', [$id])->getRowArray()) return $this->fail('Karyawan tidak ditemukan', 404);
        $body = $this->body();
        $version = trim((string) ($body['consentVersion'] ?? ''));
        if ($version === '') return $this->fail('Versi consent wajib diisi');
        if (($body['status'] ?? 'granted') !== 'granted') return $this->fail('Status consent awal harus granted');
        $now = $this->now();
        $this->db->query('INSERT INTO consent_records (employee_id, consent_version, status, granted_at, recorded_by_admin_id, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
            [$id, $version, 'granted', $now, $this->admin['id'], (string) ($body['notes'] ?? ''), $now]);
        $cid = (int) $this->db->insertID();
        $this->audit('consent.grant', 'employee', (string) $id, ['consentRecordId' => $cid, 'consentVersion' => $version]);
        return $this->ok(['consentRecord' => ['id' => $cid, 'employeeId' => $id, 'consentVersion' => $version, 'status' => 'granted', 'grantedAt' => $this->iso($now)]], 201);
    }

    public function withdrawConsent($id = null)
    {
        if ($resp = $this->guard('enrollment.write')) return $resp;
        $id = (int) $id;
        $rec = $this->db->query('SELECT * FROM consent_records WHERE id = ?', [$id])->getRowArray();
        if (!$rec) return $this->fail('Consent record tidak ditemukan', 404);
        if ($rec['status'] === 'withdrawn') return $this->ok(['consentRecord' => ['id' => $id, 'employeeId' => (int) $rec['employee_id'], 'status' => 'withdrawn', 'withdrawnAt' => $this->iso($rec['withdrawn_at'])]]);
        $now = $this->now();
        $this->db->query('UPDATE consent_records SET status = ?, withdrawn_at = ? WHERE id = ?', ['withdrawn', $now, $id]);
        $this->audit('consent.withdraw', 'employee', (string) $rec['employee_id'], ['consentRecordId' => $id]);
        return $this->ok(['consentRecord' => ['id' => $id, 'employeeId' => (int) $rec['employee_id'], 'status' => 'withdrawn', 'withdrawnAt' => $this->iso($now)]]);
    }
}
