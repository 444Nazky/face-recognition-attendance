import { registerPlugin } from '@capacitor/core';
import { attendanceRequestDecision, notificationFor } from '../scanPolicy.js';

export type NativeFaceScanStatus = 'real' | 'spoof' | 'inconclusive' | 'error' | 'cancelled' | 'closed';

export interface NativeFaceBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface NativeFaceScanResult {
  status: NativeFaceScanStatus;
  message?: string;
  images?: string[];
  box?: NativeFaceBox | null;
  imageWidth?: number;
  imageHeight?: number;
  descriptor?: number[] | null;
}

export interface NativeFaceScanOptions {
  looping?: boolean;
  cooldownSec?: number;
}

export interface NativeScanDecisionUser {
  name?: string;
  nip?: string;
  department?: string;
  kemandoran?: string;
  position?: string;
}

export interface NativeScanDecision {
  status: 'success' | 'error';
  kind?: string;
  title?: string;
  subtitle?: string;
  toastTitle?: string;
  toastSubtitle?: string;
  user?: NativeScanDecisionUser;
}

export interface NativeFaceScanPlugin {
  scan(options?: NativeFaceScanOptions): Promise<NativeFaceScanResult>;
  addListener(
    eventName: 'scanResult',
    listener: (event: NativeFaceScanResult) => void,
  ): Promise<{ remove: () => Promise<void> }>;
  submitDecision(decision: NativeScanDecision): Promise<{ accepted?: boolean }>;
}

export const NativeFaceScan = registerPlugin<NativeFaceScanPlugin>('NativeFaceScan');

export interface NativePlatformLike {
  getPlatform(): string;
  isNativePlatform(): boolean;
}

/** Native scan hanya dipakai di APK Android (Capacitor native). */
export function shouldUseNativeFaceScan(capacitor?: NativePlatformLike | null): boolean {
  if (!capacitor) return false;
  try {
    return capacitor.getPlatform() === 'android' && capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

export interface DailyStateLike {
  nextType?: 'in' | 'out';
  inRec?: unknown;
  outRec?: unknown;
}

export interface AttendanceNotice {
  title: string;
  subtitle: string;
}

/**
 * Validasi tipe absen terhadap status hari ini, sama persis dengan
 * FaceScanOverlay. Tipe mengikuti tombol yang ditekan: sudah absen pagi
 * ditolak dengan notifikasi (nama + jam), tidak berubah jadi absen pulang.
 */
export function validateAttendanceRequest(
  requestedType: 'in' | 'out' | string,
  state?: DailyStateLike | null,
  name = '',
): AttendanceNotice | null {
  if (!state) return null;
  const decision = attendanceRequestDecision({
    requestedType,
    state: { inRec: state.inRec ?? null, outRec: state.outRec ?? null },
    name,
  });
  return decision.ok ? null : { title: decision.title ?? '', subtitle: decision.subtitle ?? '' };
}

/** Judul toast sukses yang sama dengan notifikasi scan versi polosan. */
export function nativeSuccessToastTitle(name?: string, mode?: string): string {
  const who = String(name || '').trim() || 'Karyawan';
  return `${who} - Absen ${mode === 'out' ? 'Pulang' : 'Masuk'}`;
}

export interface NativeScanNotice {
  kind: 'spoof' | 'pad_inconclusive' | 'processing';
  title: string;
  subtitle: string;
}

/**
 * Petakan hasil native non-real ke notifikasi UI. Status cancelled/real
 * tidak menghasilkan notifikasi (null).
 */
export function notificationForNativeResult(
  result?: Pick<NativeFaceScanResult, 'status' | 'message'> | null,
): NativeScanNotice | null {
  const status = result?.status;
  if (!status || status === 'cancelled' || status === 'real') return null;
  const message = typeof result?.message === 'string' ? result.message.trim() : '';

  if (status === 'spoof') {
    const notice = notificationFor('spoof');
    return { kind: 'spoof', title: notice.title, subtitle: notice.subtitle };
  }
  if (status === 'inconclusive') {
    const notice = notificationFor('pad_inconclusive');
    return { kind: 'pad_inconclusive', title: notice.title, subtitle: notice.subtitle };
  }
  const notice = notificationFor('processing');
  return { kind: 'processing', title: message || notice.title, subtitle: notice.subtitle };
}

/** Ambil descriptor 128-d dari verifikasi native bila valid (semua finite). */
export function selectNativeDescriptor(
  result?: Pick<NativeFaceScanResult, 'status' | 'descriptor'> | null,
): number[] | null {
  if (!result || result.status !== 'real' || !Array.isArray(result.descriptor)) return null;
  if (result.descriptor.length !== 128) return null;
  const values = result.descriptor.map((value) => Number(value));
  if (!values.every((value) => Number.isFinite(value))) return null;
  return values;
}

/** Ambil maksimal 2 gambar JPEG data URL hanya dari hasil berstatus real. */
export function selectNativeImages(result?: NativeFaceScanResult | null): string[] {
  if (!result || result.status !== 'real' || !Array.isArray(result.images)) return [];
  return result.images
    .filter((img): img is string => typeof img === 'string' && /^data:image\/[a-z0-9.+-]+;base64,/i.test(img))
    .slice(0, 2);
}

export function isVerifiedMatch(
  match?: { score?: number } | null,
  threshold = 95,
): boolean {
  if (!match) return false;
  const score = Number(match.score);
  return Number.isFinite(score) && score >= threshold;
}

export interface AttendanceMatchLike {
  username: string;
  name?: string;
  nip?: string;
  department?: string;
  score: number;
  distance: number;
}

export interface AttendanceGeofenceLike {
  lat?: number | null;
  lng?: number | null;
  accuracy?: number | null;
  locationName?: string | null;
}

export interface BuildAttendanceRecordInput {
  now: Date;
  match: AttendanceMatchLike;
  mode: 'in' | 'out';
  date: string;
  photo?: string;
  geofence?: AttendanceGeofenceLike | null;
}

/** Bentuk record absensi sama persis dengan triggerSuccess di FaceScanOverlay. */
export function buildAttendanceRecord({
  now,
  match,
  mode,
  date,
  photo = '',
  geofence = null,
}: BuildAttendanceRecordInput) {
  return {
    id: `${now.getTime()}-${match.username}-${mode}`,
    username: match.username,
    name: match.name,
    type: mode,
    date,
    timestamp: now.toISOString(),
    matchScore: match.score,
    distance: Number(match.distance.toFixed(3)),
    photo: photo || '',
    lat: geofence?.lat ?? null,
    lng: geofence?.lng ?? null,
    accuracy: geofence?.accuracy ?? null,
    geofence: geofence?.locationName || '',
    pending: true,
  };
}
