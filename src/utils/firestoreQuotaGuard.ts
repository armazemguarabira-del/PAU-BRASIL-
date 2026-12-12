const QUOTA_STORAGE_KEY = 'af_firestore_quota_paused_until';
const DEFAULT_COOLDOWN_MS = 5 * 60 * 1000; // 5 minutos

let memoryPausedUntil = 0;

export function isFirestoreQuotaError(err: any): boolean {
  if (!err) return false;
  const code = String(err?.code || '').toLowerCase();
  const msg = String(err?.message || err || '').toLowerCase();
  return (
    code.includes('resource-exhausted') ||
    code.includes('quota-exceeded') ||
    msg.includes('resource-exhausted') ||
    msg.includes('resource exhausted') ||
    msg.includes('quota exceeded')
  );
}

export function markFirestoreQuotaExhausted(cooldownMs: number = DEFAULT_COOLDOWN_MS): void {
  const until = Date.now() + Math.max(30_000, cooldownMs);
  if (until > memoryPausedUntil) {
    memoryPausedUntil = until;
  }
  try {
    if (typeof localStorage !== 'undefined') {
      const prev = Number(localStorage.getItem(QUOTA_STORAGE_KEY) || 0);
      if (until > prev) {
        localStorage.setItem(QUOTA_STORAGE_KEY, String(until));
      }
    }
  } catch (_) {}
}

export function getFirestoreQuotaPausedUntil(): number {
  let stored = 0;
  try {
    if (typeof localStorage !== 'undefined') {
      stored = Number(localStorage.getItem(QUOTA_STORAGE_KEY) || 0) || 0;
    }
  } catch (_) {}
  return Math.max(memoryPausedUntil, stored);
}

export function isFirestoreQuotaPaused(): boolean {
  const until = getFirestoreQuotaPausedUntil();
  if (!until) return false;
  if (Date.now() >= until) {
    clearFirestoreQuotaPause();
    return false;
  }
  return true;
}

export function clearFirestoreQuotaPause(): void {
  memoryPausedUntil = 0;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(QUOTA_STORAGE_KEY);
    }
  } catch (_) {}
}
