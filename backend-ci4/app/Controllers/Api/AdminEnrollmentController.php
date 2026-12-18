<?php

namespace App\Controllers\Api;

use App\Libraries\PackageService;

class AdminEnrollmentController extends BaseApiController
{
    private const POSES = ['front', 'left', 'right'];

    private function envValue(string $key): ?string
    {
        $v = $_ENV[$key] ?? getenv($key);
        return ($v === false || $v === null || $v === '') ? null : (string) $v;
    }

    private function enabled(): bool
    {
        $raw = $this->envValue('BIOMETRIC_ENROLLMENT_ENABLED');
        if ($raw !== null) return !in_array(strtolower($raw), ['0', 'false', 'off', 'no'], true);
        return !defined('ENVIRONMENT') || ENVIRONMENT !== 'production';
    }

    private function configuredModel(): string
    {
        return $this->envValue('BIOMETRIC_ENROLLMENT_MODEL') ?? 'experimental-browser-faceapi-128';
    }

    public function config()
    {
        if ($resp = $this->guard('enrollment.read')) return $resp;
        $modelId = $this->configuredModel();
        $model = $this->db->query('SELECT * FROM biometric_models WHERE id = ?', [$modelId])->getRowArray();
        $modelData = $model ? [
            'id' => $model['id'], 'role' => $model['role'], 'displayName' => $model['display_name'],
            'dimension' => $model['dimension'] !== null ? (int) $model['dimension'] : null,
            'licenseStatus' => $model['license_status'], 'productionEnabled' => (bool) $model['production_enabled'],
        ] : ['id' => $modelId, 'missing' => true];
        return $this->ok([
            'enabled' => $this->enabled() && (bool) $model,
            'model' => $modelData,
            'poses' => self::POSES,
            'rawPhotosStored' => false,
            'notice' => 'Experimental enrollment pipeline; not production biometric validated.',
        ]);
    }

    public function index()
    {
        if ($resp = $this->guard('enrollment.read')) return $resp;
        $employeeId = $this->request->getGet('employeeId');
        $status = $this->request->getGet('status');
        $sql = 'SELECT * FROM enrollment_sessions';
        $params = [];
        $clauses = [];
        if ($employeeId) { $clauses[] = 'employee_id = ?'; $params[] = (int) $employeeId; }
        if ($status) { $clauses[] = 'status = ?'; $params[] = (string) $status; }
        if ($clauses) $sql .= ' WHERE ' . implode(' AND ', $clauses);
        $sql .= ' ORDER BY id DESC LIMIT 200';
        $rows = $this->db->query($sql, $params)->getResultArray();
        return $this->ok(['sessions' => array_map(fn($r) => $this->enrollmentPublic($r), $rows)]);
    }

    public function show($id = null)
    {
        if ($resp = $this->guard('enrollment.read')) return $resp;
        $row = $this->db->query('SELECT * FROM enrollment_sessions WHERE id = ?', [(int) $id])->getRowArray();
        if (!$row) return $this->fail('Sesi enrollment tidak ditemukan', 404);
        return $this->ok(['session' => $this->enrollmentPublic($row)]);
    }

    public function create()
    {
        if ($resp = $this->guard('enrollment.write')) return $resp;
        if (!$this->enabled()) return $this->fail('Enrollment biometrik dinonaktifkan oleh feature flag', 403);
        $body = $this->body();
        $employeeId = (int) ($body['employeeId'] ?? 0);
        $emp = $this->db->query('SELECT * FROM employees WHERE id = ?', [$employeeId])->getRowArray();
        if (!$emp) return $this->fail('Karyawan tidak ditemukan', 404);
        if (!(int) $emp['active']) return $this->fail('Karyawan tidak aktif');
        $consentId = (int) ($body['consentRecordId'] ?? 0);
        $consent = $this->db->query('SELECT * FROM consent_records WHERE id = ? AND employee_id = ?', [$consentId, $employeeId])->getRowArray();
        if (!$consent || $consent['status'] !== 'granted') return $this->fail('Consent granted yang valid diperlukan sebelum enrollment');
        $modelId = (string) ($body['modelId'] ?? $this->configuredModel());
        if ($modelId !== $this->configuredModel()) return $this->fail('Model embedding tidak diizinkan oleh konfigurasi server');
        $model = $this->db->query("SELECT * FROM biometric_models WHERE id = ? AND role = 'embedding'", [$modelId])->getRowArray();
        if (!$model) return $this->fail('Model embedding tidak terdaftar');
        $now = $this->now();
        $this->db->query(
            "INSERT INTO enrollment_sessions (employee_id, created_by_admin_id, consent_record_id, model_id, dimension, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'capturing', ?, ?)",
            [$employeeId, $this->admin['id'], $consentId, $model['id'], (int) $model['dimension'], $now, $now]
        );
        $id = (int) $this->db->insertID();
        $this->audit('enrollment.session.create', 'enrollment_session', (string) $id, ['employeeId' => $employeeId, 'modelId' => $model['id']]);
        $row = $this->db->query('SELECT * FROM enrollment_sessions WHERE id = ?', [$id])->getRowArray();
        return $this->ok(['session' => $this->enrollmentPublic($row)], 201);
    }

    private function validateDescriptor($raw, int $dimension): array
    {
        if (!is_array($raw) || count($raw) !== $dimension) throw new \InvalidArgumentException("Descriptor harus terdiri dari {$dimension} angka");
        $out = [];
        foreach ($raw as $v) {
            if (!is_int($v) && !is_float($v)) throw new \InvalidArgumentException('Descriptor mengandung nilai tidak valid');
            $f = (float) $v;
            if (!is_finite($f)) throw new \InvalidArgumentException('Descriptor mengandung nilai tidak valid');
            $out[] = $f;
        }
        return $out;
    }

    private function refreshStatus(int $sessionId): string
    {
        $captures = $this->db->query('SELECT * FROM enrollment_captures WHERE session_id = ?', [$sessionId])->getResultArray();
        $all = true;
        foreach (self::POSES as $pose) {
            $found = false;
            foreach ($captures as $c) { if ($c['pose'] === $pose && (int) $c['passed'] === 1) { $found = true; break; } }
            if (!$found) { $all = false; break; }
        }
        $anyFailed = false;
        foreach ($captures as $c) { if (!(int) $c['passed']) { $anyFailed = true; break; } }
        $status = $all ? 'ready_for_review' : ($anyFailed ? 'quality_failed' : 'capturing');
        $this->db->query('UPDATE enrollment_sessions SET status = ?, updated_at = ? WHERE id = ?', [$status, $this->now(), $sessionId]);
        return $status;
    }

    public function captures($id = null)
    {
        if ($resp = $this->guard('enrollment.write')) return $resp;
        $id = (int) $id;
        $session = $this->db->query('SELECT * FROM enrollment_sessions WHERE id = ?', [$id])->getRowArray();
        if (!$session) return $this->fail('Sesi enrollment tidak ditemukan', 404);
        if (!in_array($session['status'], ['capturing', 'quality_failed'], true)) return $this->fail('Sesi berstatus ' . $session['status'] . ' tidak dapat menerima capture', 409);
        $body = $this->body();
        $pose = (string) ($body['pose'] ?? '');
        if (!in_array($pose, self::POSES, true)) return $this->fail('Pose harus front, left, atau right');
        $passed = ($body['passed'] ?? false) === true;
        $quality = (float) ($body['qualityScore'] ?? 0);
        if ($quality < 0 || $quality > 100) return $this->fail('qualityScore harus 0-100');
        $descriptorJson = null;
        if ($passed) {
            try { $descriptorJson = json_encode($this->validateDescriptor($body['descriptor'] ?? null, (int) $session['dimension'])); }
            catch (\InvalidArgumentException $e) { return $this->fail($e->getMessage()); }
        }
        $now = $this->now();
        $existing = $this->db->query('SELECT id FROM enrollment_captures WHERE session_id = ? AND pose = ?', [$id, $pose])->getRowArray();
        if ($existing) {
            $this->db->query('UPDATE enrollment_captures SET quality_score = ?, passed = ?, failure_reason = ?, descriptor = ?, captured_at = ? WHERE id = ?',
                [$quality, $passed ? 1 : 0, (string) ($body['failureReason'] ?? ''), $descriptorJson, $now, $existing['id']]);
        } else {
            $this->db->query('INSERT INTO enrollment_captures (session_id, pose, quality_score, passed, failure_reason, descriptor, captured_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
                [$id, $pose, $quality, $passed ? 1 : 0, (string) ($body['failureReason'] ?? ''), $descriptorJson, $now]);
        }
        $status = $this->refreshStatus($id);
        $this->audit('enrollment.capture', 'enrollment_session', (string) $id, ['pose' => $pose, 'passed' => $passed, 'qualityScore' => $quality, 'status' => $status]);
        $row = $this->db->query('SELECT * FROM enrollment_sessions WHERE id = ?', [$id])->getRowArray();
        return $this->ok(['session' => $this->enrollmentPublic($row)], 201);
    }

    public function submit($id = null)
    {
        if ($resp = $this->guard('enrollment.write')) return $resp;
        $id = (int) $id;
        $session = $this->db->query('SELECT * FROM enrollment_sessions WHERE id = ?', [$id])->getRowArray();
        if (!$session) return $this->fail('Sesi enrollment tidak ditemukan', 404);
        if (!in_array($session['status'], ['capturing', 'quality_failed', 'ready_for_review'], true)) return $this->fail('Status sesi tidak mengizinkan submit', 409);
        $status = $this->refreshStatus($id);
        $row = $this->db->query('SELECT * FROM enrollment_sessions WHERE id = ?', [$id])->getRowArray();
        if ($status !== 'ready_for_review') return $this->fail('Ketiga pose (front, left, right) harus lolos kualitas sebelum review', 422, ['session' => $this->enrollmentPublic($row)]);
        return $this->ok(['session' => $this->enrollmentPublic($row)]);
    }

    public function review($id = null)
    {
        if ($resp = $this->guard('enrollment.approve')) return $resp;
        $id = (int) $id;
        $session = $this->db->query('SELECT * FROM enrollment_sessions WHERE id = ?', [$id])->getRowArray();
        if (!$session) return $this->fail('Sesi enrollment tidak ditemukan', 404);
        if ($session['status'] !== 'ready_for_review') return $this->fail('Sesi belum siap untuk review', 409);
        $body = $this->body();
        $decision = (string) ($body['decision'] ?? '');
        if (!in_array($decision, ['approve', 'reject'], true)) return $this->fail('decision harus approve atau reject');
        $notes = (string) ($body['notes'] ?? '');
        $captures = $this->db->query('SELECT * FROM enrollment_captures WHERE session_id = ?', [$id])->getResultArray();
        foreach (self::POSES as $pose) {
            $ok = false;
            foreach ($captures as $c) if ($c['pose'] === $pose && (int) $c['passed'] === 1 && $c['descriptor']) $ok = true;
            if (!$ok) return $this->fail('Capture lengkap untuk ketiga pose diperlukan');
        }
        $now = $this->now();
        if ($decision === 'reject') {
            $this->db->transBegin();
            try {
                $this->db->query('UPDATE enrollment_sessions SET status = ?, rejection_reason = ?, review_notes = ?, reviewed_by_admin_id = ?, reviewed_at = ?, updated_at = ? WHERE id = ?',
                    ['rejected', (string) ($body['reason'] ?? $notes ?: 'Ditolak operator'), $notes, $this->admin['id'], $now, $now, $id]);
                $this->db->query('UPDATE enrollment_captures SET descriptor = NULL WHERE session_id = ?', [$id]);
                $this->db->transCommit();
            } catch (\Throwable $e) { $this->db->transRollback(); throw $e; }
            $this->audit('enrollment.reject', 'enrollment_session', (string) $id, ['reason' => (string) ($body['reason'] ?? $notes)]);
            $row = $this->db->query('SELECT * FROM enrollment_sessions WHERE id = ?', [$id])->getRowArray();
            return $this->ok(['session' => $this->enrollmentPublic($row)]);
        }
        $consent = $this->db->query('SELECT * FROM consent_records WHERE id = ?', [$session['consent_record_id']])->getRowArray();
        if (!$consent || $consent['status'] !== 'granted') return $this->fail('Consent tidak lagi berlaku');
        $embeddings = [];
        $qualitySum = 0.0;
        foreach (self::POSES as $pose) {
            foreach ($captures as $c) {
                if ($c['pose'] === $pose && $c['passed']) {
                    $embeddings[] = json_decode($c['descriptor'], true);
                    $qualitySum += (float) $c['quality_score'];
                }
            }
        }
        $avgQuality = $qualitySum / count(self::POSES);
        $maxRow = $this->db->query('SELECT COALESCE(MAX(template_version), 0) AS v FROM biometric_templates WHERE employee_id = ?', [$session['employee_id']])->getRowArray();
        $nextVersion = ((int) $maxRow['v']) + 1;
        $this->db->transBegin();
        $templateId = null;
        try {
            $this->db->query("UPDATE biometric_templates SET status = 'revoked', revoked_at = ?, revoke_reason = ? WHERE employee_id = ? AND status = 'approved'",
                [$now, "superseded by template v{$nextVersion}", $session['employee_id']]);
            $this->db->query(
                "INSERT INTO biometric_templates (employee_id, template_version, model_id, dimension, embedding, quality_score, status, created_by_admin_id, approved_by_admin_id, consent_record_id, created_at, approved_at) VALUES (?, ?, ?, ?, ?, ?, 'approved', ?, ?, ?, ?, ?)",
                [$session['employee_id'], $nextVersion, $session['model_id'], (int) $session['dimension'], json_encode($embeddings), $avgQuality, $session['created_by_admin_id'], $this->admin['id'], $session['consent_record_id'], $now, $now]
            );
            $templateId = (int) $this->db->insertID();
            $this->db->query("UPDATE employees SET enrollment_status = 'approved', current_template_version = ?, updated_at = ? WHERE id = ?", [$nextVersion, $now, $session['employee_id']]);
            $this->db->query('UPDATE enrollment_sessions SET status = ?, review_notes = ?, reviewed_by_admin_id = ?, reviewed_at = ?, updated_at = ? WHERE id = ?',
                ['approved', $notes, $this->admin['id'], $now, $now, $id]);
            $this->db->query('UPDATE enrollment_captures SET descriptor = NULL WHERE session_id = ?', [$id]);
            $this->db->transCommit();
        } catch (\Throwable $e) { $this->db->transRollback(); throw $e; }
        $this->audit('enrollment.approve', 'enrollment_session', (string) $id, ['employeeId' => (int) $session['employee_id'], 'templateId' => $templateId, 'templateVersion' => $nextVersion, 'modelId' => $session['model_id']]);
        $pkg = (new PackageService())->touch('admin:' . $this->admin['id']);
        $row = $this->db->query('SELECT * FROM enrollment_sessions WHERE id = ?', [$id])->getRowArray();
        return $this->ok([
            'session' => $this->enrollmentPublic($row),
            'template' => ['id' => $templateId, 'employeeId' => (int) $session['employee_id'], 'templateVersion' => $nextVersion, 'modelId' => $session['model_id'], 'dimension' => (int) $session['dimension'], 'status' => 'approved'],
            'packageVersion' => $pkg['packageVersion'] ?? null,
        ]);
    }

    public function cancel($id = null)
    {
        if ($resp = $this->guard('enrollment.write')) return $resp;
        $id = (int) $id;
        $session = $this->db->query('SELECT * FROM enrollment_sessions WHERE id = ?', [$id])->getRowArray();
        if (!$session) return $this->fail('Sesi enrollment tidak ditemukan', 404);
        if (in_array($session['status'], ['approved', 'rejected', 'cancelled'], true)) return $this->fail('Sesi sudah final', 409);
        $this->db->transBegin();
        try {
            $this->db->query("UPDATE enrollment_sessions SET status = 'cancelled', updated_at = ? WHERE id = ?", [$this->now(), $id]);
            $this->db->query('UPDATE enrollment_captures SET descriptor = NULL WHERE session_id = ?', [$id]);
            $this->db->transCommit();
        } catch (\Throwable $e) { $this->db->transRollback(); throw $e; }
        $this->audit('enrollment.cancel', 'enrollment_session', (string) $id);
        $row = $this->db->query('SELECT * FROM enrollment_sessions WHERE id = ?', [$id])->getRowArray();
        return $this->ok(['session' => $this->enrollmentPublic($row)]);
    }

    public function employeeTemplates($id = null)
    {
        if ($resp = $this->guard('enrollment.read')) return $resp;
        $rows = $this->db->query('SELECT id, employee_id, template_version, model_id, dimension, quality_score, status, approved_at, revoked_at, revoke_reason FROM biometric_templates WHERE employee_id = ? ORDER BY template_version DESC', [(int) $id])->getResultArray();
        return $this->ok(['templates' => array_map(fn($t) => [
            'id' => (int) $t['id'], 'employeeId' => (int) $t['employee_id'], 'templateVersion' => (int) $t['template_version'],
            'modelId' => $t['model_id'], 'dimension' => (int) $t['dimension'], 'qualityScore' => (float) $t['quality_score'],
            'status' => $t['status'], 'approvedAt' => $this->iso($t['approved_at']), 'revokedAt' => $this->iso($t['revoked_at']), 'revokeReason' => $t['revoke_reason'],
        ], $rows)]);
    }

    public function revokeTemplate($id = null)
    {
        if ($resp = $this->guard('templates.revoke')) return $resp;
        $id = (int) $id;
        $tpl = $this->db->query('SELECT * FROM biometric_templates WHERE id = ?', [$id])->getRowArray();
        if (!$tpl) return $this->fail('Template tidak ditemukan', 404);
        if ($tpl['status'] === 'revoked') return $this->ok(['template' => ['id' => $id, 'status' => 'revoked']]);
        $now = $this->now();
        $reason = (string) ($this->body()['reason'] ?? 'revoked by admin');
        $this->db->transBegin();
        try {
            $this->db->query("UPDATE biometric_templates SET status = 'revoked', revoked_at = ?, revoke_reason = ? WHERE id = ?", [$now, $reason, $id]);
            $active = $this->db->query("SELECT * FROM biometric_templates WHERE employee_id = ? AND status = 'approved' ORDER BY template_version DESC LIMIT 1", [$tpl['employee_id']])->getRowArray();
            if (!$active) $this->db->query("UPDATE employees SET enrollment_status = 'not_enrolled', current_template_version = 0, updated_at = ? WHERE id = ?", [$now, $tpl['employee_id']]);
            $this->db->transCommit();
        } catch (\Throwable $e) { $this->db->transRollback(); throw $e; }
        $this->audit('template.revoke', 'biometric_template', (string) $id, ['employeeId' => (int) $tpl['employee_id'], 'reason' => $reason]);
        (new PackageService())->touch('admin:' . $this->admin['id']);
        return $this->ok(['template' => ['id' => $id, 'status' => 'revoked']]);
    }

    public function models()
    {
        if ($resp = $this->guard('enrollment.read')) return $resp;
        $rows = $this->db->query('SELECT * FROM biometric_models ORDER BY role, id')->getResultArray();
        return $this->ok(['models' => array_map(fn($m) => [
            'id' => $m['id'], 'role' => $m['role'], 'displayName' => $m['display_name'],
            'dimension' => $m['dimension'] !== null ? (int) $m['dimension'] : null,
            'licenseStatus' => $m['license_status'], 'productionEnabled' => (bool) $m['production_enabled'], 'notes' => $m['notes'],
        ], $rows)]);
    }
}
