// mobile/lib/timing-arrival.ts
// "Timing data still arriving" on the report / export screens (Phase 3c).
// A device sends its own times (T1 press, T4 release, T11 result sound) with
// its telemetry, a little after the answer. So right after a session, a
// report can be missing some. The note never blocks an export; it goes away
// once everything is in.
//
// Shown when a session in the report's scope
//   - finished less than 2 minutes ago, or
//   - is still running, or finished less than 30 minutes ago, and some of its
//     timed answers (answer_timings rows with a result) still lack T1, T4 or T11.
// After 30 minutes a time that never came (device switched off before its
// telemetry window, no clock) is given up on, so the note can't stay forever.
//
// Pure: no imports, so node --test can run it.

export const JUST_FINISHED_MS = 2 * 60_000;
export const ARRIVAL_WINDOW_MS = 30 * 60_000;

export type ArrivalSession = { status: string | null; finished_at: string | null };
export type ArrivalRow = { press_at: string | null; release_at: string | null; device_result_at: string | null };

export type Arrival = { show: boolean; arrived: number; total: number; text: string };

/** Running, or finished less than 30 minutes ago: its timing may still come. */
export function stillArriving(s: ArrivalSession, now: number): boolean {
  if (s.status !== "finished") return s.status === "in_progress" || s.status === "paused";
  const t = s.finished_at ? Date.parse(s.finished_at) : NaN;
  return Number.isFinite(t) && now - t < ARRIVAL_WINDOW_MS;
}

export function justFinished(s: ArrivalSession, now: number): boolean {
  if (s.status !== "finished" || !s.finished_at) return false;
  const t = Date.parse(s.finished_at);
  return Number.isFinite(t) && now - t >= -60_000 && now - t < JUST_FINISHED_MS; // a minute of phone-clock slack
}

const complete = (r: ArrivalRow) => !!r.press_at && !!r.release_at && !!r.device_result_at;

/**
 * sessions: the sessions in scope that may still get timing (stillArriving);
 * rows: their timed answers.
 */
export function timingArrival(sessions: ArrivalSession[], rows: ArrivalRow[], now: number): Arrival {
  const recent = sessions.filter((s) => stillArriving(s, now));
  const total = recent.length ? rows.length : 0;
  const arrived = recent.length ? rows.filter(complete).length : 0;
  const show = recent.some((s) => justFinished(s, now)) || arrived < total;
  const text = total > 0
    ? `Timing data still arriving (${arrived} of ${total} answers) — refresh in a moment`
    : "Timing data still arriving — refresh in a moment";
  return { show, arrived, total, text };
}
