// supabase/functions/_shared/latency.ts
// Small helpers for answer timing (migration 30), shared by grade-answer and
// device-telemetry.

export const DAY_MS = 86_400_000;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const asUuid = (v: unknown) => (typeof v === "string" && UUID_RE.test(v) ? v : null);

// A device / phone time in epoch milliseconds → ISO string.
//   missing          → { iso: null, bad: false }
//   not a number, or more than 24 h from the server's time
//                    → { iso: null, bad: true }   (stored as null, clock_synced = false)
export function epochMs(v: unknown, nowMs: number): { iso: string | null; bad: boolean } {
  if (v === null || v === undefined || v === "") return { iso: null, bad: false };
  const n = typeof v === "number"
    ? v
    : typeof v === "string" && /^[0-9]{1,16}$/.test(v.trim()) ? Number(v.trim()) : NaN;
  if (!Number.isFinite(n) || Math.abs(n - nowMs) > DAY_MS) return { iso: null, bad: true };
  return { iso: new Date(Math.round(n)).toISOString(), bad: false };
}

// Milliseconds from a to b (ISO strings), or null
export function msBetween(a: string | null | undefined, b: string | null | undefined): number | null {
  if (!a || !b) return null;
  const d = Date.parse(b) - Date.parse(a);
  return Number.isFinite(d) ? d : null;
}

// Keeps the function alive for p after the response is sent (Supabase Edge
// Runtime). Never throws; failures inside p must be handled by p itself.
export function inBackground(p: Promise<unknown>) {
  const rt = (globalThis as { EdgeRuntime?: { waitUntil?: (p: Promise<unknown>) => void } }).EdgeRuntime;
  const safe = p.catch((e) => console.error("background task failed:", e));
  if (rt?.waitUntil) rt.waitUntil(safe);
}

// Drops undefined values (PostgREST upserts only the keys that are sent)
export function defined<T extends Record<string, unknown>>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}
