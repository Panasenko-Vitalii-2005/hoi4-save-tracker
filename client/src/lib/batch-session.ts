export const BATCH_SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_ITEMS = 1000;
const MAX_RECORD_LENGTH = 1024 * 1024;

export interface BatchSession {
  expiresAt: number;
  items: { hash: string; name: string; confirmed: boolean }[];
}

export interface BatchSessionState {
  session: BatchSession | null;
  issue: "expired" | "invalid" | "unavailable" | null;
}

const keyFor = (accountId: string) => `hoi4:batch:v1:${encodeURIComponent(accountId)}`;

function isSession(value: unknown): value is BatchSession {
  if (!value || typeof value !== "object") return false;
  const { expiresAt, items } = value as Partial<BatchSession>;
  if (!Number.isSafeInteger(expiresAt) || !Array.isArray(items) ||
      items.length === 0 || items.length > MAX_ITEMS) return false;
  const hashes = new Set<string>();
  for (const item of items) {
    if (!item || typeof item.hash !== "string" || !/^[a-f0-9]{64}$/.test(item.hash) ||
        hashes.has(item.hash) || typeof item.name !== "string" || item.name.length > 255 ||
        !item.name.toLowerCase().endsWith(".hoi4") || typeof item.confirmed !== "boolean") return false;
    hashes.add(item.hash);
  }
  return true;
}

export function readBatchSession(accountId?: string): BatchSessionState {
  if (!accountId) return { session: null, issue: null };
  let raw: string | null;
  try {
    raw = sessionStorage.getItem(keyFor(accountId));
  } catch {
    return { session: null, issue: "unavailable" };
  }
  if (raw === null) return { session: null, issue: null };
  try {
    const value: unknown = raw.length <= MAX_RECORD_LENGTH ? JSON.parse(raw) : null;
    if (!isSession(value) || value.expiresAt > Date.now() + BATCH_SESSION_TTL_MS) {
      return { session: null, issue: "invalid" };
    }
    if (value.expiresAt <= Date.now()) return { session: null, issue: "expired" };
    return { session: value, issue: null };
  } catch {
    return { session: null, issue: "invalid" };
  }
}

export function writeBatchSession(accountId: string, session: BatchSession | null): boolean {
  try {
    const key = keyFor(accountId);
    if (session === null) {
      sessionStorage.removeItem(key);
      return true;
    }
    if (!isSession(session)) return false;
    const raw = JSON.stringify(session);
    if (raw.length > MAX_RECORD_LENGTH) return false;
    sessionStorage.setItem(key, raw);
    return true;
  } catch {
    return false;
  }
}
