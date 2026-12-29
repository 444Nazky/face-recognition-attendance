// Utilitas sinkronisasi mobile: bersihkan antrean & data pegawai yang sudah
// dihapus dari admin dashboard agar mobile tidak menampilkan error validasi
// "wajah tidak cocok dengan data master pegawai" untuk pegawai yang hilang.

export function normalizeSyncUsername(value) {
  return String(value || '').trim().toLowerCase();
}

export function serverUsernameSet(users) {
  const set = new Set();
  for (const user of Array.isArray(users) ? users : []) {
    const username = normalizeSyncUsername(user?.username);
    if (username) set.add(username);
  }
  return set;
}

export function stalePendingUsernames(pending, users) {
  const serverUsers = serverUsernameSet(users);
  const stale = new Set();
  for (const record of Array.isArray(pending) ? pending : []) {
    const username = normalizeSyncUsername(record?.username);
    if (username && !serverUsers.has(username)) stale.add(username);
  }
  return stale;
}

export function isDeletedEmployeeValidation(validations) {
  const status = validations?.employeeStatus;
  if (!status || status.ok !== false) return false;
  return /tidak ditemukan di server/i.test(String(status.reason || ''));
}

export function failedValidationDetails(validations) {
  if (!validations || typeof validations !== 'object') return [];
  const deletedEmployee = isDeletedEmployeeValidation(validations);
  return Object.entries(validations)
    .filter(([key, value]) => value && value.ok === false && !(deletedEmployee && key === 'faceRecognition'))
    .map(([key, value]) => `${key}: ${value.reason || 'gagal'}`);
}
