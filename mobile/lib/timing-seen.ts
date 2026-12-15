// mobile/lib/timing-seen.ts
// T3 / T10: tell the server when the dashboard saw a press or a result
// (rpc mark_timing_seen, migration 30). Pure logic with the call and the
// timers passed in: unit-tested in tests/timing-seen.test.mjs.
//
// The answer_timings row only exists after the device's upload has arrived,
// so mark_timing_seen returns false until then. It is retried with the SAME
// seen_at every 2 s for up to 60 s. Fire-and-forget: never blocks the screen,
// skipped when the phone is offline, never queued for later.
// Stops early when the server refuses (e.g. "Not your session"): a retry
// can't change that. A plain network failure is retried inside the window.

export const SEEN_RETRY_MS = 2000;
export const SEEN_MAX_MS = 60000;

export type SeenKind = "press" | "result";
export type SeenOutcome = "saved" | "gave_up" | "refused" | "offline" | "cancelled";

type RpcResult = { data: unknown; error: { message: string; code?: string } | null };

export type SeenDeps = {
  rpc: (pressId: string, kind: SeenKind, seenAtIso: string) => Promise<RpcResult>;
  isOnline: () => boolean;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
};

/** A server refusal has a Postgres error code; a network failure doesn't. */
function refusedByServer(error: { code?: string }): boolean {
  return typeof error.code === "string" && error.code.length > 0;
}

export function markTimingSeen(
  pressId: string,
  kind: SeenKind,
  seenAt: number,
  deps: SeenDeps
): { cancel: () => void; done: Promise<SeenOutcome> } {
  const now = deps.now ?? Date.now;
  const setTimer = deps.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>));
  const startedAt = now();
  const seenAtIso = new Date(seenAt).toISOString();
  let cancelled = false;
  let handle: unknown = null;
  let finish: (o: SeenOutcome) => void = () => {};
  const done = new Promise<SeenOutcome>((resolve) => {
    finish = resolve;
  });

  const attempt = async () => {
    handle = null;
    if (cancelled) return finish("cancelled");
    if (!deps.isOnline()) return finish("offline"); // never queued
    let res: RpcResult;
    try {
      res = await deps.rpc(pressId, kind, seenAtIso);
    } catch (e) {
      res = { data: null, error: { message: e instanceof Error ? e.message : String(e) } };
    }
    if (cancelled) return finish("cancelled");
    if (res.error && refusedByServer(res.error)) return finish("refused");
    if (!res.error && res.data === true) return finish("saved");
    // false (row not there yet) or a network failure: again, inside the window
    if (now() - startedAt + SEEN_RETRY_MS > SEEN_MAX_MS) return finish("gave_up");
    handle = setTimer(() => void attempt(), SEEN_RETRY_MS);
  };

  void attempt();
  return {
    cancel: () => {
      cancelled = true;
      if (handle !== null) {
        clearTimer(handle);
        handle = null;
        finish("cancelled");
      }
    },
    done,
  };
}
