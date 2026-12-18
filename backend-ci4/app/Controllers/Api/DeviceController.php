<?php

namespace App\Controllers\Api;

use App\Libraries\PackageService;

class DeviceController extends BaseApiController
{
    public function register()
    {
        try {
            $body = $this->body();
            $deviceId = trim((string) ($body['deviceId'] ?? ''));
            $name = trim((string) ($body['name'] ?? ''));
            $ownerType = (string) ($body['ownerType'] ?? 'personal');
            $ownerLabel = trim((string) ($body['ownerLabel'] ?? ''));
            if (!preg_match('/^[A-Za-z0-9_.:-]{8,80}$/', $deviceId)) return $this->fail('deviceId tidak valid');
            if ($name === '' || strlen($name) > 80) return $this->fail('Nama perangkat wajib diisi (maks 80 karakter)');
            if (!in_array($ownerType, ['company', 'personal'], true)) return $this->fail('ownerType harus company atau personal');
            $publicKey = $this->normalizePublicKey((string) ($body['publicKey'] ?? ''));
            $key = openssl_pkey_get_public($publicKey);
            if ($key === false) return $this->fail('publicKey tidak valid');
            $details = openssl_pkey_get_details($key);
            if (($details['type'] ?? null) !== OPENSSL_KEYTYPE_EC || (($details['ec']['curve_name'] ?? '') !== 'prime256v1' && ($details['ec']['curve_name'] ?? '') !== 'secp256r1')) {
                return $this->fail('publicKey harus ECDSA P-256 (prime256v1)');
            }
            $existing = $this->db->query('SELECT * FROM devices WHERE id = ?', [$deviceId])->getRowArray();
            if ($existing) {
                if (trim($existing['public_key']) === trim($publicKey)) {
                    return $this->ok(['device' => ['id' => $existing['id'], 'status' => $existing['status'], 'name' => $existing['name'], 'ownerType' => $existing['owner_type']]]);
                }
                return $this->fail('deviceId sudah terdaftar dengan kunci berbeda', 409);
            }
            $now = $this->now();
            $this->db->query(
                "INSERT INTO devices (id, name, owner_type, owner_label, public_key, key_algorithm, platform_info, app_version, status, registered_at) VALUES (?, ?, ?, ?, ?, 'ECDSA_P256_SHA256', ?, ?, 'pending_approval', ?)",
                [$deviceId, $name, $ownerType, $ownerLabel, $publicKey, json_encode($body['platformInfo'] ?? new \stdClass()), (string) ($body['appVersion'] ?? ''), $now]
            );
            $this->audit('device.register', 'device', $deviceId, ['ownerType' => $ownerType], 'device', $deviceId);
            return $this->ok(['device' => ['id' => $deviceId, 'status' => 'pending_approval', 'name' => $name, 'ownerType' => $ownerType]], 201);
        } catch (\Throwable $e) {
            return $this->fail($e->getMessage() ?: 'Registrasi perangkat gagal');
        }
    }

    public function packagePublicKey()
    {
        $pkg = new PackageService();
        return $this->ok(['signAlgorithm' => 'ed25519', 'publicKeyPem' => $pkg->publicKeyPem()]);
    }

    public function config()
    {
        if ($resp = $this->requireDevice()) return $resp;
        $pkg = new PackageService();
        $latest = $pkg->ensureLatestPackage('device:' . $this->device['id']);
        return $this->ok([
            'serverTime' => gmdate('Y-m-d\TH:i:s\Z'),
            'device' => [
                'id' => $this->device['id'], 'name' => $this->device['name'], 'ownerType' => $this->device['owner_type'],
                'status' => $this->device['status'], 'offlineTtlHours' => $pkg->offlineTtlHours($this->device),
            ],
            'compliance' => [
                'offlineTtlHours' => $pkg->offlineTtlHours($this->device),
                'offlineExpiryBehavior' => 'lock_identification_preserve_pending_attendance_require_revalidation',
                'kioskModeRequired' => false,
            ],
            'packageVersion' => $latest['packageVersion'],
            'modelRegistry' => $latest['manifest']['modelRegistry'],
        ]);
    }

    public function templatePackage()
    {
        if ($resp = $this->requireDevice()) return $resp;
        $sinceRaw = $this->request->getGet('since');
        $since = $sinceRaw !== null && $sinceRaw !== '' ? (int) $sinceRaw : 0;
        if ($since < 0) return $this->fail('since harus angka >= 0');
        $pkg = new PackageService();
        $result = $pkg->getPackageSince($since, 'device:' . $this->device['id']);
        $this->db->query('UPDATE devices SET last_sync_at = ? WHERE id = ?', [$this->now(), $this->device['id']]);
        if (empty($result['upToDate'])) {
            $this->audit('device.template_package.fetch', 'template_package', (string) $result['packageVersion'], ['since' => $since, 'fullSnapshot' => !empty($result['fullSnapshot'])], 'device', $this->device['id']);
        }
        return $this->ok($result);
    }

    public function attendanceBatch()
    {
        if ($resp = $this->requireDevice()) return $resp;
        try {
            $body = $this->body();
            $clientBatchId = trim((string) ($body['clientBatchId'] ?? ''));
            if (!preg_match('/^[A-Za-z0-9_.:-]{8,80}$/', $clientBatchId)) return $this->fail('clientBatchId tidak valid');
            $events = $body['events'] ?? null;
            if (!is_array($events) || count($events) < 1 || count($events) > 500) return $this->fail('events harus array 1-500 event');
            $existing = $this->db->query('SELECT * FROM attendance_batches WHERE batch_uuid = ?', [$clientBatchId])->getRowArray();
            if ($existing) {
                if ($existing['device_id'] !== $this->device['id']) return $this->fail('clientBatchId sudah dipakai perangkat lain', 409);
                $ack = json_decode($existing['ack_json'], true) ?: [];
                $ack['idempotentReplay'] = true;
                return $this->ok($ack);
            }
            $now = $this->now();
            $results = [];
            $this->db->transBegin();
            try {
                $this->db->query("INSERT INTO attendance_batches (batch_uuid, device_id, status, event_count, ack_json, received_at) VALUES (?, ?, 'processing', ?, '{}', ?)",
                    [$clientBatchId, $this->device['id'], count($events), $now]);
                $batchId = (int) $this->db->insertID();
                foreach ($events as $ev) {
                    $eventUuid = trim((string) ($ev['eventUuid'] ?? ''));
                    if (!preg_match('/^[A-Za-z0-9_.:-]{8,80}$/', $eventUuid)) { $results[] = ['eventUuid' => $eventUuid, 'status' => 'rejected', 'reason' => 'invalid_event_uuid']; continue; }
                    $type = (string) ($ev['type'] ?? '');
                    if (!in_array($type, ['in', 'out'], true)) { $results[] = ['eventUuid' => $eventUuid, 'status' => 'rejected', 'reason' => 'invalid_type']; continue; }
                    $eventAtRaw = (string) ($ev['eventAt'] ?? '');
                    $eventAtTs = strtotime($eventAtRaw);
                    if ($eventAtTs === false) { $results[] = ['eventUuid' => $eventUuid, 'status' => 'rejected', 'reason' => 'invalid_event_at']; continue; }
                    $employeeCode = trim((string) ($ev['employeeId'] ?? ''));
                    $emp = $this->db->query('SELECT * FROM employees WHERE employee_id = ?', [$employeeCode])->getRowArray();
                    if (!$emp) { $results[] = ['eventUuid' => $eventUuid, 'status' => 'rejected', 'reason' => 'employee_not_found']; continue; }
                    if (!(int) $emp['active']) { $results[] = ['eventUuid' => $eventUuid, 'status' => 'rejected', 'reason' => 'employee_inactive']; continue; }
                    $dup = $this->db->query('SELECT * FROM attendance_events WHERE event_uuid = ?', [$eventUuid])->getRowArray();
                    if ($dup) { $results[] = ['eventUuid' => $eventUuid, 'status' => 'duplicate', 'attendanceId' => (int) $dup['id'], 'resolutionStatus' => $dup['resolution_status']]; continue; }
                    $iso = gmdate('Y-m-d\TH:i:s\Z', $eventAtTs);
                    $date = gmdate('Y-m-d', $eventAtTs);
                    $conflict = $this->db->query("SELECT id, event_uuid, device_id FROM attendance_events WHERE employee_id = ? AND date = ? AND type = ? AND resolution_status != 'rejected' ORDER BY id LIMIT 1",
                        [$emp['id'], $date, $type])->getRowArray();
                    $resolution = $conflict ? 'conflict_pending_review' : 'accepted';
                    $note = $conflict ? ('conflicting event ' . ($conflict['event_uuid'] ?: 'legacy#' . $conflict['id']) . ' from device ' . $conflict['device_id']) : '';
                    $num = function ($v) { return is_numeric($v) ? (float) $v : null; };
                    $this->db->query(
                        'INSERT INTO attendance_events (event_uuid, batch_id, device_id, employee_id, employee_code, type, date, event_at, client_event_at, match_score, margin, pad_score, resolution_status, conflict_note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
                        [$eventUuid, $batchId, $this->device['id'], $emp['id'], $emp['employee_id'], $type, $date, $iso, $iso, $num($ev['matchScore'] ?? null), $num($ev['margin'] ?? null), $num($ev['padScore'] ?? null), $resolution, $note, $now]
                    );
                    $row = ['eventUuid' => $eventUuid, 'status' => $resolution, 'attendanceId' => (int) $this->db->insertID(), 'resolutionStatus' => $resolution];
                    if ($conflict) $row['conflictWith'] = $conflict['event_uuid'] ?: ('legacy#' . $conflict['id']);
                    $results[] = $row;
                }
                $ack = ['clientBatchId' => $clientBatchId, 'deviceId' => $this->device['id'], 'serverTime' => gmdate('Y-m-d\TH:i:s\Z'), 'results' => $results];
                $this->db->query("UPDATE attendance_batches SET status = 'processed', ack_json = ? WHERE id = ?", [json_encode($ack), $batchId]);
                $this->db->query('UPDATE devices SET last_sync_at = ? WHERE id = ?', [$this->now(), $this->device['id']]);
                $this->db->transCommit();
            } catch (\Throwable $e) {
                $this->db->transRollback();
                throw $e;
            }
            $conflicts = count(array_filter($results, fn($r) => $r['status'] === 'conflict_pending_review'));
            $rejected = count(array_filter($results, fn($r) => $r['status'] === 'rejected'));
            $this->audit('device.attendance_batch.processed', 'attendance_batch', $clientBatchId, ['count' => count($events), 'conflicts' => $conflicts, 'rejected' => $rejected], 'device', $this->device['id']);
            return $this->ok($ack, 201);
        } catch (\Throwable $e) {
            return $this->fail($e->getMessage() ?: 'Batch attendance gagal diproses');
        }
    }
}
