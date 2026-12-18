<?php

namespace App\Controllers\Api;

use App\Libraries\PackageService;

class AdminSystemController extends BaseApiController
{
    private function enrollmentEnabled(): bool
    {
        $raw = $_ENV['BIOMETRIC_ENROLLMENT_ENABLED'] ?? getenv('BIOMETRIC_ENROLLMENT_ENABLED');
        if ($raw !== false && $raw !== null && $raw !== '') return !in_array(strtolower((string) $raw), ['0', 'false', 'off', 'no'], true);
        return !defined('ENVIRONMENT') || ENVIRONMENT !== 'production';
    }

    public function stats()
    {
        if ($resp = $this->guard('attendance.read')) return $resp;
        $today = gmdate('Y-m-d');
        $users = (int) $this->db->query('SELECT COUNT(*) AS c FROM employees WHERE active = 1')->getRowArray()['c'];
        $withFace = (int) $this->db->query("SELECT COUNT(DISTINCT employee_id) AS c FROM biometric_templates WHERE status = 'approved'")->getRowArray()['c'];
        $todayAttendance = (int) $this->db->query('SELECT COUNT(*) AS c FROM attendance_events WHERE date = ?', [$today])->getRowArray()['c'];
        $total = (int) $this->db->query('SELECT COUNT(*) AS c FROM attendance_events')->getRowArray()['c'];
        return $this->ok(['users' => $users, 'withFace' => $withFace, 'todayAttendance' => $todayAttendance, 'totalAttendance' => $total]);
    }

    public function attendance()
    {
        if ($resp = $this->guard('attendance.read')) return $resp;
        $limit = min(max(1, (int) ($this->request->getGet('limit') ?? 200)), 500);
        $rows = $this->db->query("SELECT a.*, e.name, e.nip FROM attendance_events a JOIN employees e ON e.id = a.employee_id ORDER BY a.event_at DESC LIMIT {$limit}")->getResultArray();
        return $this->ok(['attendance' => array_map(fn($r) => [
            'id' => (int) $r['id'], 'userId' => (int) $r['employee_id'], 'username' => $r['employee_code'], 'name' => $r['name'],
            'type' => $r['type'], 'date' => $r['date'], 'timestamp' => $this->iso($r['event_at']),
            'matchScore' => $r['match_score'] !== null ? (float) $r['match_score'] : null, 'device' => $r['device_id'],
            'photo' => '', 'lat' => null, 'lng' => null, 'accuracy' => null, 'geofence' => '',
            'eventUuid' => $r['event_uuid'], 'deviceId' => $r['device_id'],
            'resolutionStatus' => $r['resolution_status'], 'conflictNote' => $r['conflict_note'] ?? '',
        ], $rows)]);
    }

    public function auditLogs()
    {
        if ($resp = $this->guard('audit.read')) return $resp;
        $limit = min(max(1, (int) ($this->request->getGet('limit') ?? 200)), 500);
        $rows = $this->db->query("SELECT * FROM audit_logs ORDER BY id DESC LIMIT {$limit}")->getResultArray();
        return $this->ok(['logs' => array_map(fn($r) => [
            'id' => (int) $r['id'], 'actorType' => $r['actor_type'], 'actorId' => $r['actor_id'], 'action' => $r['action'],
            'targetType' => $r['target_type'], 'targetId' => $r['target_id'],
            'details' => json_decode($r['details_json'] ?: '{}', true) ?: [],
            'ip' => $r['ip'], 'userAgent' => $r['user_agent'], 'createdAt' => $this->iso($r['created_at']),
        ], $rows)]);
    }

    public function settings()
    {
        if ($resp = $this->guard(null, false)) return $resp;
        $pkg = new PackageService();
        $ttl = $pkg->offlineTtlHours();
        return $this->ok([
            'offlineTtlHours' => $ttl,
            'configuredOfflineTtlHours' => (float) $pkg->getSetting('offline_ttl_hours', '72'),
            'biometricEnrollmentEnabled' => $this->enrollmentEnabled(),
            'biometricEnrollmentModel' => $_ENV['BIOMETRIC_ENROLLMENT_MODEL'] ?? getenv('BIOMETRIC_ENROLLMENT_MODEL') ?: 'experimental-browser-faceapi-128',
        ]);
    }

    public function updateSettings()
    {
        if ($resp = $this->guard('settings.manage')) return $resp;
        $body = $this->body();
        $ttl = (float) ($body['offlineTtlHours'] ?? 0);
        if ($ttl < 1 || $ttl > 720) return $this->fail('offlineTtlHours harus antara 1 dan 720 jam');
        $pkg = new PackageService();
        $pkg->setSetting('offline_ttl_hours', (string) $ttl);
        $this->audit('settings.update', 'settings', 'offline_ttl_hours', ['offlineTtlHours' => $ttl]);
        return $this->ok(['offlineTtlHours' => $ttl]);
    }

    public function schedules()
    {
        if ($resp = $this->guard(null, false)) return $resp;
        $rows = $this->db->query('SELECT * FROM schedules ORDER BY id')->getResultArray();
        return $this->ok(['schedules' => array_map(fn($s) => [
            'id' => $s['id'], 'name' => $s['name'], 'startMinute' => (int) $s['start_minute'],
            'endMinute' => (int) $s['end_minute'], 'crossesMidnight' => (bool) $s['crosses_midnight'],
            'graceInMinutes' => (int) $s['grace_in_minutes'], 'graceOutMinutes' => (int) $s['grace_out_minutes'],
            'active' => (bool) $s['active'],
        ], $rows)]);
    }

    public function updateSchedules()
    {
        if ($resp = $this->guard('settings.manage')) return $resp;
        $list = $this->body()['schedules'] ?? null;
        if (!is_array($list)) return $this->fail('schedules harus berupa array');
        $now = $this->now();
        $this->db->transBegin();
        try {
            $this->db->query('DELETE FROM schedules');
            foreach ($list as $item) {
                $id = trim((string) ($item['id'] ?? ''));
                $name = trim((string) ($item['name'] ?? ''));
                $start = (int) ($item['startMinute'] ?? -1);
                $end = (int) ($item['endMinute'] ?? -1);
                if ($id === '' || $name === '' || $start < 0 || $start > 1439 || $end < 0 || $end > 1439) {
                    throw new \InvalidArgumentException('Data jadwal tidak valid');
                }
                $this->db->query('INSERT INTO schedules (id, name, start_minute, end_minute, crosses_midnight, grace_in_minutes, grace_out_minutes, active, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
                    [$id, $name, $start, $end, !empty($item['crossesMidnight']) ? 1 : 0, max(0, (int) ($item['graceInMinutes'] ?? 15)), max(0, (int) ($item['graceOutMinutes'] ?? 15)), ($item['active'] ?? true) ? 1 : 0, $now]);
            }
            $this->db->transCommit();
        } catch (\Throwable $e) {
            $this->db->transRollback();
            return $this->fail($e->getMessage() ?: 'Gagal menyimpan jadwal');
        }
        $this->audit('schedules.update', 'schedules', 'all', ['count' => count($list)]);
        return $this->ok(['ok' => true, 'count' => count($list)]);
    }
}
