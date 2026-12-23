export type AdminRole = 'super_admin' | 'operator' | 'auditor';
export type AdminSession = {
  admin: { id: number; email: string; role: AdminRole; permissions: string[] };
  csrfToken: string;
  expiresAt: string;
};

export type Employee = {
  id: number;
  employeeId: string;
  name: string;
  username: string;
  nip: string;
  role: string;
  department: string;
  departmentId: number | null;
  position: string;
  kemandoran: string;
  active: boolean;
  enrollmentStatus: string;
  currentTemplateVersion: number;
  hasFace: boolean;
  templateVersion: number;
  createdAt: string;
  updatedAt: string;
};

export type EnrollmentConfig = {
  enabled: boolean;
  model: { id: string; role?: string; displayName?: string; dimension?: number; licenseStatus?: string; productionEnabled?: boolean; missing?: boolean };
  poses: ['front', 'left', 'right'];
  rawPhotosStored: boolean;
  notice: string;
};

export type EnrollmentCapture = {
  pose: string;
  qualityScore: number;
  passed: boolean;
  failureReason: string;
  hasDescriptor: boolean;
  capturedAt: string;
};

export type EnrollmentSession = {
  id: number;
  employeeId: number;
  consentRecordId: number;
  modelId: string;
  dimension: number;
  status: string;
  reviewNotes: string;
  rejectionReason: string;
  createdAt: string;
  updatedAt: string;
  reviewedAt?: string;
  captures: EnrollmentCapture[];
};

export type DeviceRow = {
  id: string;
  name: string;
  ownerType: 'company' | 'personal';
  ownerLabel: string;
  status: 'pending_approval' | 'approved' | 'revoked';
  keyAlgorithm: string;
  offlineTtlHours: number | null;
  appVersion: string;
  registeredAt: string;
  approvedAt: string | null;
  revokedAt: string | null;
  revokeReason: string;
  lastSeenAt: string | null;
  lastSyncAt: string | null;
};

export type AuditLog = {
  id: number;
  actorType: string;
  actorId: string;
  action: string;
  targetType: string;
  targetId: string;
  details: Record<string, unknown>;
  createdAt: string;
};

export type FraudCheckReason = { code: string; severity: 'fraud' | 'suspect'; message: string };

export type FraudCheck = {
  attendanceId: number;
  verdict: 'valid' | 'suspect' | 'fraud';
  score: number;
  identityScore: number | null;
  padScore: number | null;
  padWide: number | null;
  faceCount: number | null;
  duplicateOf: number[];
  reasons: FraudCheckReason[];
  metrics: Record<string, unknown>;
  checkedAt: string;
};

export type FraudCheckEvidence = {
  id: number;
  faceCount: number | null;
  box: { x: number; y: number; width: number; height: number } | null;
  descriptor: number[] | null;
};

export type LocalAiReason = { code: string; severity?: string; message: string };

export type LocalAiAnnotation = {
  shape: 'circle' | 'box';
  box: { x: number; y: number; width: number; height: number };
  label: string;
  color?: string;
  caption: string;
  verdict?: string;
  confidence?: number;
  spoofScore?: number | null;
  faceDetected?: boolean;
  imageWidth?: number;
  imageHeight?: number;
};

export type LocalAiCheck = {
  attendanceId: number;
  modelId: string;
  verdict: 'valid' | 'fraud_suspected' | 'manual_review';
  confidence: number;
  spoofScore: number | null;
  reasons: LocalAiReason[];
  metrics: Record<string, unknown>;
  annotation?: LocalAiAnnotation | null;
  vlm: Record<string, unknown> | null;
  evaluationMode: boolean;
  latencyMs: number | null;
  checkedAt: string;
};

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

let csrfToken = '';
let unauthorizedHandler: (() => void) | null = null;

export function setCsrfToken(token: string): void {
  csrfToken = token || '';
}
export function getCsrfToken(): string {
  return csrfToken;
}
export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}
export const setOnUnauthorized = setUnauthorizedHandler;

type RequestOptions = { method?: string; body?: unknown; timeoutMs?: number };

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const method = (options.method || 'GET').toUpperCase();
  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method) && csrfToken) headers['X-CSRF-Token'] = csrfToken;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 20000);
  try {
    const res = await fetch(`/api/admin${path}`, {
      method,
      headers,
      credentials: 'include',
      signal: controller.signal,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 401 && path !== '/login') unauthorizedHandler?.();
      throw new ApiError((data as { error?: string }).error || `Permintaan gagal (HTTP ${res.status})`, res.status);
    }
    return data as T;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    if (err instanceof DOMException && err.name === 'AbortError') throw new ApiError('Waktu koneksi habis', 408);
    throw new ApiError(err instanceof Error ? err.message : 'Tidak dapat terhubung ke server', 0);
  } finally {
    clearTimeout(timeout);
  }
}

export const adminApi = {
  session: async (): Promise<AdminSession> => {
    const data = await request<AdminSession>('/session');
    setCsrfToken(data.csrfToken);
    return data;
  },
  login: async (email: string, password: string): Promise<AdminSession> => {
    const data = await request<AdminSession>('/login', { method: 'POST', body: { email, password } });
    setCsrfToken(data.csrfToken);
    return data;
  },
  logout: async (): Promise<void> => {
    await request('/logout', { method: 'POST' });
    setCsrfToken('');
  },
  listEmployees: (search = '') =>
    request<{ employees: Employee[] }>(`/employees${search ? `?search=${encodeURIComponent(search)}` : ''}`),
  getEmployee: (id: number) => request<{ employee: Employee }>(`/employees/${id}`),
  createEmployee: (payload: { name: string; employeeId: string; nip?: string; department?: string; departmentId?: number | null; position?: string; kemandoran?: string; active?: boolean }) =>
    request<{ employee: Employee }>('/employees', { method: 'POST', body: payload }),
  updateEmployee: (id: number, payload: Partial<{ name: string; employeeId: string; nip: string; department: string; departmentId: number | null; position: string; kemandoran: string; active: boolean }>) =>
    request<{ employee: Employee }>(`/employees/${id}`, { method: 'PUT', body: payload }),
  deleteEmployee: (id: number) =>
    request<{ ok: boolean; id: number }>(`/employees/${id}`, { method: 'DELETE' }),
  saveEmployeeFace: (id: number, payload: { descriptors: number[][]; avatar?: string; qualityScore?: number }) =>
    request<{ employee: Employee; template: { id: number; templateVersion: number } }>(`/employees/${id}/face`, { method: 'POST', body: payload }),
  employeeHistory: (id: number) => request<{
    consentRecords: Array<{ id: number; consentVersion: string; status: string; grantedAt: string; withdrawnAt: string | null }>;
    enrollmentSessions: Array<{ id: number; status: string; modelId: string; dimension: number; createdAt: string; reviewedAt: string | null; rejectionReason: string }>;
    templates: Array<{ id: number; templateVersion: number; modelId: string; dimension: number; qualityScore: number; status: string; createdAt: string; approvedAt: string | null; revokedAt: string | null; revokeReason: string }>;
  }>(`/employees/${id}/history`),
  grantConsent: (employeeId: number, consentVersion: string, notes = '') =>
    request<{ consentRecord: { id: number; employeeId: number; consentVersion: string; status: string; grantedAt: string } }>(`/employees/${employeeId}/consent`, { method: 'POST', body: { consentVersion, notes } }),
  withdrawConsent: (consentId: number) => request<{ consentRecord: { id: number; status: string } }>(`/consents/${consentId}/withdraw`, { method: 'POST' }),
  enrollmentConfig: () => request<EnrollmentConfig>('/enrollment/config'),
  createEnrollmentSession: (payload: { employeeId: number; consentRecordId: number; modelId?: string }) =>
    request<{ session: EnrollmentSession }>('/enrollment/sessions', { method: 'POST', body: payload }),
  submitEnrollmentCapture: (sessionId: number, payload: { pose: string; qualityScore: number; passed: boolean; failureReason?: string; descriptor?: number[] }) =>
    request<{ session: EnrollmentSession }>(`/enrollment/sessions/${sessionId}/captures`, { method: 'POST', body: payload }),
  submitEnrollmentForReview: (sessionId: number) =>
    request<{ session: EnrollmentSession }>(`/enrollment/sessions/${sessionId}/submit`, { method: 'POST' }),
  reviewEnrollment: (sessionId: number, payload: { decision: 'approve' | 'reject'; notes?: string; reason?: string }) =>
    request<{ session: EnrollmentSession; template?: { id: number; templateVersion: number }; packageVersion?: number }>(`/enrollment/sessions/${sessionId}/review`, { method: 'POST', body: payload }),
  cancelEnrollment: (sessionId: number) =>
    request<{ session: EnrollmentSession }>(`/enrollment/sessions/${sessionId}/cancel`, { method: 'POST' }),
  getEnrollmentSession: (sessionId: number) => request<{ session: EnrollmentSession }>(`/enrollment/sessions/${sessionId}`),
  revokeTemplate: (id: number, reason = '') => request<{ template: { id: number; status: string } }>(`/templates/${id}/revoke`, { method: 'POST', body: { reason } }),
  listDevices: () => request<{ devices: DeviceRow[] }>('/devices'),
  approveDevice: (id: string) => request<{ device: { id: string; status: string } }>(`/devices/${encodeURIComponent(id)}/approve`, { method: 'POST' }),
  revokeDevice: (id: string, reason = '') => request<{ device: { id: string; status: string } }>(`/devices/${encodeURIComponent(id)}/revoke`, { method: 'POST', body: { reason } }),
  stats: () => request<{ users: number; withFace: number; todayAttendance: number; totalAttendance: number }>('/stats'),
  listAttendance: (limit = 500) => request<{ attendance: Array<Record<string, unknown>> }>(`/attendance?limit=${limit}`),
  fraudChecks: (limit = 500) => request<{ checks: FraudCheck[] }>(`/attendance/fraud-checks?limit=${limit}`),
  runFraudCheck: (items: FraudCheckEvidence[]) =>
    request<{ checks: FraudCheck[] }>('/attendance/fraud-check', { method: 'POST', body: { items }, timeoutMs: 120000 }),
  localAiChecks: (limit = 1000) =>
    request<{
      checks: LocalAiCheck[];
      evaluationMode: boolean;
      scope?: string;
      today?: string;
      alwaysOn?: boolean;
      watcherActive?: boolean;
      watcherIntervalMs?: number | null;
      model: { modelId: string; available: boolean };
      vlm?: { available: boolean; modelId: string; reason?: string };
    }>(`/attendance/local-ai-checks?limit=${limit}`),
  runLocalAiCheck: (items: Array<{ id: number }>) =>
    request<{ checks: LocalAiCheck[]; skipped?: number; today?: string; scope?: string; evaluationMode: boolean }>('/attendance/local-ai-check', { method: 'POST', body: { items }, timeoutMs: 180000 }),
  runLocalAiVlm: (id: number) =>
    request<{ check: LocalAiCheck; evaluationMode: boolean }>('/attendance/local-ai-vlm-check', { method: 'POST', body: { id }, timeoutMs: 240000 }),
  auditLogs: (limit = 200) => request<{ logs: AuditLog[] }>(`/audit-logs?limit=${limit}`),
  settings: () => request<{ offlineTtlHours: number; configuredOfflineTtlHours: number; biometricEnrollmentEnabled: boolean; biometricEnrollmentModel: string }>('/settings'),
  updateSettings: (payload: { offlineTtlHours: number }) => request<{ offlineTtlHours: number }>('/settings', { method: 'PUT', body: payload }),
  listDepartments: () => request<{ departments: Array<{ id: number; name: string }> }>('/departments'),
  latestPackage: () => request<{ packageVersion: number; kind: string; signAlgorithm: string; generatedAt: string; employeeCount: number; templateCount: number }>('/template-packages/latest'),
  buildPackage: () => request<{ packageVersion: number; signAlgorithm: string }>('/template-packages/build', { method: 'POST' }),
};
