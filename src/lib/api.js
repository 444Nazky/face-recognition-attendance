async function request(url, options = {}, timeoutMs = 12000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `Permintaan gagal (HTTP ${res.status})`);
      err.status = res.status;
      err.validations = data.validations || null;
      err.data = data;
      throw err;
    }
    return data;
  } catch (err) {
    if (err?.name === 'AbortError') throw new Error('Waktu koneksi ke server habis.');
    if (err instanceof TypeError) throw new Error('Tidak bisa terhubung ke server. Periksa alamat server / Wi-Fi.');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

const json = (body) => ({
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

export const api = {
  health: (endpoint) => request(`${endpoint}/health`, {}, 5000),
  sync: (endpoint) => request(`${endpoint}/sync`),
  postAttendance: (endpoint, payload) =>
    request(`${endpoint}/attendance`, { method: 'POST', ...json(payload) }, 30000),
  listUsers: () => request('/api/users'),
  createUser: (payload) => request('/api/users', { method: 'POST', ...json(payload) }),
  updateUser: (id, payload) => request(`/api/users/${id}`, { method: 'PUT', ...json(payload) }),
  deleteUser: (id) => request(`/api/users/${id}`, { method: 'DELETE' }),
  listAttendance: (query = '') => request(`/api/attendance${query}`),
  stats: () => request('/api/stats'),
  appVersion: (endpoint) => request(`${endpoint}/app-version`),
};
