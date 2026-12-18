<?php

namespace App\Controllers\Api;

use App\Libraries\PackageService;

class AdminDeviceController extends BaseApiController
{
    public function index()
    {
        if ($resp = $this->guard('devices.read')) return $resp;
        $rows = $this->db->query('SELECT * FROM devices ORDER BY registered_at DESC')->getResultArray();
        return $this->ok(['devices' => array_map(fn($d) => [
            'id' => $d['id'], 'name' => $d['name'], 'ownerType' => $d['owner_type'], 'ownerLabel' => $d['owner_label'],
            'status' => $d['status'], 'keyAlgorithm' => $d['key_algorithm'],
            'offlineTtlHours' => $d['offline_ttl_hours'] !== null ? (float) $d['offline_ttl_hours'] : null,
            'appVersion' => $d['app_version'], 'registeredAt' => $this->iso($d['registered_at']),
            'approvedAt' => $this->iso($d['approved_at']), 'revokedAt' => $this->iso($d['revoked_at']),
            'revokeReason' => $d['revoke_reason'], 'lastSeenAt' => $this->iso($d['last_seen_at']), 'lastSyncAt' => $this->iso($d['last_sync_at']),
        ], $rows)]);
    }

    public function approve($id = null)
    {
        if ($resp = $this->guard('devices.manage')) return $resp;
        $id = (string) $id;
        $device = $this->db->query('SELECT * FROM devices WHERE id = ?', [$id])->getRowArray();
        if (!$device) return $this->fail('Perangkat tidak ditemukan', 404);
        if ($device['status'] === 'revoked') return $this->fail('Perangkat revoked tidak dapat langsung di-approve', 409);
        $now = $this->now();
        $this->db->query("UPDATE devices SET status = 'approved', approved_at = ?, approved_by_admin_id = ? WHERE id = ?", [$now, $this->admin['id'], $id]);
        $this->audit('device.approve', 'device', $id);
        return $this->ok(['device' => ['id' => $id, 'status' => 'approved', 'approvedAt' => $this->iso($now)]]);
    }

    public function revoke($id = null)
    {
        if ($resp = $this->guard('devices.manage')) return $resp;
        $id = (string) $id;
        $device = $this->db->query('SELECT * FROM devices WHERE id = ?', [$id])->getRowArray();
        if (!$device) return $this->fail('Perangkat tidak ditemukan', 404);
        $now = $this->now();
        $reason = (string) ($this->body()['reason'] ?? 'revoked by admin');
        $this->db->query("UPDATE devices SET status = 'revoked', revoked_at = ?, revoked_by_admin_id = ?, revoke_reason = ? WHERE id = ?", [$now, $this->admin['id'], $reason, $id]);
        $this->audit('device.revoke', 'device', $id, ['reason' => $reason]);
        return $this->ok(['device' => ['id' => $id, 'status' => 'revoked', 'revokedAt' => $this->iso($now)]]);
    }

    public function latestPackage()
    {
        if ($resp = $this->guard('template_packages.read')) return $resp;
        $p = (new PackageService())->ensureLatestPackage();
        return $this->ok([
            'packageVersion' => $p['packageVersion'], 'kind' => $p['kind'], 'signAlgorithm' => $p['signAlgorithm'],
            'signature' => $p['signature'], 'generatedAt' => $p['manifest']['generatedAt'],
            'employeeCount' => count(array_filter($p['manifest']['employees'], fn($e) => !empty($e['active']))),
            'templateCount' => count($p['manifest']['templates']),
        ]);
    }

    public function buildPackage()
    {
        if ($resp = $this->guard('template_packages.read')) return $resp;
        $p = (new PackageService())->buildNewPackage('admin:' . $this->admin['id']);
        $this->audit('template_package.build', 'template_package', (string) $p['packageVersion']);
        return $this->ok(['packageVersion' => $p['packageVersion'], 'signature' => $p['signature'], 'signAlgorithm' => $p['signAlgorithm']], 201);
    }
}
