import { beforeEach, describe, expect, it, vi } from 'vitest';
import { adminApi, ApiError, setCsrfToken, setOnUnauthorized, getCsrfToken } from '../../src/lib/ts/adminApi.ts';

describe('adminApi session/CSRF client', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    setCsrfToken('');
    setOnUnauthorized(null);
  });

  it('login stores CSRF token and sends credentials', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      admin: { id: 1, email: 'a@b.c', role: 'super_admin', permissions: ['employees.read'] },
      csrfToken: 'csrf-123', expiresAt: '2030-01-01T00:00:00.000Z',
    }), { status: 200, headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    const s = await adminApi.login('a@b.c', 'secret');
    expect(s.admin.role).toBe('super_admin');
    expect(getCsrfToken()).toBe('csrf-123');
    const [url, opts] = fetchMock.mock.calls[0] as any;
    expect(url).toBe('/api/admin/login');
    expect(opts.credentials).toBe('include');
  });

  it('adds X-CSRF-Token on mutation but not GET', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ employees: [] }), { status: 200, headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    setCsrfToken('tok-9');
    await adminApi.listEmployees();
    await adminApi.createEmployee({ name: 'X', employeeId: 'EMP-1' });
    expect((fetchMock.mock.calls[0] as any)[1].headers['X-CSRF-Token']).toBeUndefined();
    expect((fetchMock.mock.calls[1] as any)[1].headers['X-CSRF-Token']).toBe('tok-9');
  });

  it('handles 401 unauthorized callback and throws ApiError', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'Sesi admin kedaluwarsa' }), { status: 401 })));
    const handler = vi.fn();
    setOnUnauthorized(handler);
    await expect(adminApi.listDevices()).rejects.toBeInstanceOf(ApiError);
    expect(handler).toHaveBeenCalledTimes(1);
  });
});
