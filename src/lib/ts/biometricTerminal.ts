import { registerPlugin } from '@capacitor/core';

export interface BiometricTerminalStatus {
  identificationEnabled: boolean;
  attendanceAllowed: boolean;
  registrySource: string;
  detectorModel: string;
  embeddingModel: string;
  embeddingExperimental: boolean;
  embeddingProductionEnabled: boolean;
  padModel: string;
  padInternalBenchmarkOnly: boolean;
  padProductionEnabled: boolean;
  padAllowInAttendance: boolean;
  modelsPresent: Record<string, boolean>;
  offlineTtlHours: number;
  gateMode: 'ACTIVE' | 'EXPIRED_LOCKED' | 'REVOKED_LOCKED';
  lastServerVerifiedAtMs: number | null;
  pendingAttendanceEvents: number;
  packageVersion: number;
  kioskModeRequired: boolean;
  databaseEncrypted: string;
  keyStorage: string;
  cameraLifecycle: string;
  framesProcessed: number;
  xnnpackBaseline: boolean;
}

export interface BiometricTerminalPlugin {
  getStatus(): Promise<BiometricTerminalStatus>;
  startCamera(): Promise<{ cameraLifecycle: string; note?: string }>;
  stopCamera(): Promise<{ cameraLifecycle: string }>;
  configureEndpoint(options: { endpoint: string }): Promise<{ endpoint: string }>;
  getDeviceIdentity(): Promise<{ deviceId: string; publicKeyBase64Der: string; endpointConfigured: boolean }>;
  syncNow(): Promise<{ queued: boolean }>;
}

export const BiometricTerminal = registerPlugin<BiometricTerminalPlugin>('BiometricTerminal');
