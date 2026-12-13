// mobile/lib/latency-plan.ts
// Latency Test Mode (admin only): the rules and the plan of a run.
//   - clip names: <word>_<8 hex>.wav in the latency-clips bucket; the clip id
//     the device caches by is the name without ".wav" (firmware clipIdOk:
//     letters, digits, - and _, at most 40)
//   - the schedule: which device(s) get which word on each step
//   - coil safety numbers (gap, dwell, cap, cooldown)
//   - grouping a two-device run's sessions back into one run
//
// Pure: no imports, so node --test can run it.

export type TestType = "dots" | "answer" | "full";
/** Two devices answering: in turn (LT-05, default) or at the same moment. */
export type TwoDeviceMode = "alternating" | "simultaneous";

export const DEFAULT_TRIALS = 30;
export const MAX_TRIALS = 50; // per device per run (coil safety)
export const GAP_MS = 2000; // dots down between trials, at least
export const DWELL_MS: Record<TestType, number> = { dots: 3000, answer: 1000, full: 3000 };
export const RESULT_TIMEOUT_MS = 40000; // no result by then = a lost answer
export const REJOIN_TIMEOUT_MS = 45000; // device back on Realtime after an answer / sync
export const READY_TIMEOUT_MS = 30000; // device online and not busy before a trial
export const SYNC_EVERY = 10; // trials between telemetry checkpoints
export const SYNC_WAIT_MS = 45000; // how long a checkpoint waits for the device's "sync"
export const COOLDOWN_MS = 120000; // per device, between runs
export const MAX_LOST_IN_A_ROW = 3; // a device that loses this many answers in a row stops the run

const WORD_MAX = 30;

/** Letters only, upper case, 1–30 letters; null if that leaves nothing or too much. */
export function clipWord(raw: string): string | null {
  const w = (raw ?? "").toUpperCase().replace(/[^A-Z]/g, "");
  return w.length > 0 && w.length <= WORD_MAX ? w : null;
}

/** File name for a new clip; rand8 = 8 hex characters. */
export function clipFileName(word: string, rand8: string): string {
  const w = clipWord(word);
  if (!w || !/^[0-9a-f]{8}$/.test(rand8)) throw new Error("bad clip word or id");
  return `${w.toLowerCase()}_${rand8}.wav`;
}

export type ClipName = { name: string; clipId: string; word: string };

/** A bucket file name → its clip id and word; null for anything else. */
export function parseClipName(name: string): ClipName | null {
  const m = /^([a-z]{1,30})_([0-9a-f]{8})\.wav$/.exec(name ?? "");
  if (!m) return null;
  return { name, clipId: name.slice(0, -4), word: m[1].toUpperCase() };
}

/** The firmware's rule for a clip id. */
export function clipIdOk(id: string): boolean {
  return /^[A-Za-z0-9_-]{1,40}$/.test(id ?? "");
}

/** A guess at the word from an uploaded file's own name ("cat.wav", "CAT-take2.wav"). */
export function wordFromFileName(fileName: string): string {
  const base = (fileName ?? "").replace(/\.[^.]*$/, "");
  const first = base.split(/[^A-Za-z]+/).find((p) => p.length > 0) ?? "";
  return clipWord(first) ?? "";
}

export function clampTrials(n: number): number {
  if (!Number.isFinite(n)) return DEFAULT_TRIALS;
  return Math.min(MAX_TRIALS, Math.max(1, Math.round(n)));
}

export type Step = {
  index: number;
  /** 1, 2, … — per device (in an alternating run both devices have a trial 1). */
  trialNo: number;
  deviceIds: string[];
  /** Which word / clip of the run (they take turns). */
  itemIndex: number;
};

/**
 * The run, step by step.
 * - one device: `trials` steps
 * - two devices, dots: parallel, one step sends to both (LT-03)
 * - two devices, answer / full, alternating: A, B, A, B … — `trials` per device,
 *   both get the same word in a round (LT-05)
 * - two devices, answer / full, simultaneous: one step = both answer at once
 */
export function buildSchedule(type: TestType, deviceIds: string[], trials: number, items: number, mode: TwoDeviceMode = "alternating"): Step[] {
  const n = clampTrials(trials);
  const k = Math.max(1, items);
  const steps: Step[] = [];
  if (deviceIds.length === 2 && type !== "dots" && mode === "alternating") {
    for (let i = 0; i < n * 2; i++) {
      const round = Math.floor(i / 2);
      steps.push({ index: i, trialNo: round + 1, deviceIds: [deviceIds[i % 2]], itemIndex: round % k });
    }
    return steps;
  }
  for (let i = 0; i < n; i++) steps.push({ index: i, trialNo: i + 1, deviceIds: [...deviceIds], itemIndex: i % k });
  return steps;
}

/** After this step, hold for a telemetry checkpoint? (every 10 trials, not after the last) */
export function isSyncPoint(steps: Step[], i: number): boolean {
  const s = steps[i];
  const next = steps[i + 1];
  return !!s && !!next && s.trialNo % SYNC_EVERY === 0 && next.trialNo !== s.trialNo;
}

export type RunRow = {
  session_id: string;
  device_id: string | null;
  device_code: string | null;
  test_type: string | null;
  started_by: string | null;
  started_at: string;
  ended_at: string | null;
  end_outcome?: string | null;
  word_trials?: number | null;
  answer_trials?: number | null;
  answer_results?: number | null;
  active_devices_min?: number | null;
  active_devices_max?: number | null;
};

/** ms until this device may start another run (0 = now). A run still open counts as just ended. */
export function cooldownLeftMs(runs: RunRow[], deviceId: string, now: number): number {
  let last = 0;
  for (const r of runs) {
    if (r.device_id !== deviceId) continue;
    const t = r.ended_at ? Date.parse(r.ended_at) : now;
    if (t > last) last = t;
  }
  return last ? Math.max(0, last + COOLDOWN_MS - now) : 0;
}

export type RunGroup = {
  key: string;
  sessions: RunRow[];
  testType: string | null;
  deviceCodes: string[];
  startedAt: string;
  endedAt: string | null;
};

const SAME_RUN_MS = 20000;

/**
 * A two-device run is two test sessions started together by the same admin:
 * put them back into one run. Newest first.
 */
export function groupRuns(runs: RunRow[]): RunGroup[] {
  const sorted = [...runs].sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at));
  const groups: RunGroup[] = [];
  for (const r of sorted) {
    const g = groups[groups.length - 1];
    const first = g?.sessions[0];
    if (g && first && first.started_by === r.started_by && first.test_type === r.test_type
      && g.sessions.length < 2 && Math.abs(Date.parse(first.started_at) - Date.parse(r.started_at)) <= SAME_RUN_MS) {
      g.sessions.push(r);
      g.deviceCodes.push(r.device_code ?? "?");
      if (Date.parse(r.started_at) < Date.parse(g.startedAt)) g.startedAt = r.started_at;
      g.endedAt = !g.endedAt || !r.ended_at ? null : (Date.parse(r.ended_at) > Date.parse(g.endedAt) ? r.ended_at : g.endedAt);
      continue;
    }
    groups.push({ key: r.session_id, sessions: [r], testType: r.test_type, deviceCodes: [r.device_code ?? "?"], startedAt: r.started_at, endedAt: r.ended_at });
  }
  for (const g of groups) g.deviceCodes.sort();
  return groups;
}

/**
 * Filters for get_latency_stats / the trials functions that pick out one run.
 * One device: its session. Two: the run's time window, test sessions only
 * (the app runs one test at a time, so nothing else is in that window).
 */
export function runFilter(g: RunGroup): Record<string, string | boolean> {
  if (g.sessions.length === 1) return { session_id: g.sessions[0].session_id };
  const f: Record<string, string | boolean> = { is_test: true, from: g.startedAt };
  if (g.endedAt) f.to = new Date(Date.parse(g.endedAt) + 1000).toISOString();
  return f;
}

/**
 * The press id for a warm-up answer: 36 characters (the firmware needs that)
 * but NOT a uuid, so grade-answer and device-telemetry never store a timing
 * row for it. The warm-up only gets the clip into the device's cache; it never
 * reaches get_latency_stats, the trials table or the CSV.
 */
export function warmupPressId(hex28: string): string {
  const h = (hex28 ?? "").toLowerCase().replace(/[^0-9a-f]/g, "").padEnd(28, "0").slice(0, 28);
  return `warmup00-${h.slice(0, 4)}-${h.slice(4, 8)}-${h.slice(8, 12)}-${h.slice(12, 24)}`;
}

export function isWarmupPressId(id: string): boolean {
  return /^warmup00-/.test(id ?? "");
}
