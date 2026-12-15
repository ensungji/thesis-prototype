// mobile/lib/answer-timer.ts
// The live answer timer on a learner's card (docs/answer-timing-plan.md,
// "Live answer timer"). Pure logic, no imports: unit-tested in
// tests/answer-timer.test.mjs.
//
// Firmware v8.0 sends press_id and press_at (epoch ms, device clock, NTP-synced)
// in its "answering" presence / alive message. The timer counts from press_at,
// converted to phone time with the phone's measured offset (lib/phone-clock).
// If that would be negative or absurd (clocks disagree), it counts from the
// moment the app received the press instead.
// It stops when that learner's result arrives ("Correct · 4.8 s"), or shows
// "No result" after 40 s. A result that arrives later still replaces it.

/** No result this long after the press → "No result". */
export const NO_RESULT_MS = 40000;
/** A press that seems older than this when it arrives → the clocks disagree. */
export const MAX_PRESS_LAG_MS = 15000;

export type TimerResult = "correct" | "wrong" | "review" | "not_graded";

export type AnswerTimer = {
  pressId: string;
  studentId: string;
  /** The word the device was showing (from the press), if it said. */
  sessionWordId: string | null;
  /** Phone time (ms) the press reached the app (T3). */
  receivedAt: number;
  /** Phone time (ms) the count starts from. */
  startAt: number;
  /** true: counted from the device's press_at; false: from receivedAt. */
  fromPressAt: boolean;
  result: TimerResult | null;
  /** Phone time (ms) the result reached the app (T10). */
  endedAt: number | null;
};

export type TimerState =
  | { kind: "running"; elapsedMs: number }
  | { kind: "result"; result: TimerResult; elapsedMs: number }
  | { kind: "no_result" };

/**
 * Where the count starts, in phone time.
 * pressAt: device epoch ms (≈ server time after NTP); phoneOffsetMs: server − phone.
 */
export function pressStart(
  pressAt: number | null | undefined,
  receivedAt: number,
  phoneOffsetMs: number | null
): { startAt: number; fromPressAt: boolean } {
  if (typeof pressAt !== "number" || !Number.isFinite(pressAt) || pressAt <= 0) {
    return { startAt: receivedAt, fromPressAt: false };
  }
  const pressPhone = pressAt - (phoneOffsetMs ?? 0);
  const lag = receivedAt - pressPhone;
  if (lag < 0 || lag > MAX_PRESS_LAG_MS) return { startAt: receivedAt, fromPressAt: false };
  return { startAt: pressPhone, fromPressAt: true };
}

export function startTimer(p: {
  pressId: string;
  studentId: string;
  sessionWordId?: string | null;
  pressAt?: number | null;
  receivedAt: number;
  phoneOffsetMs: number | null;
}): AnswerTimer {
  const { startAt, fromPressAt } = pressStart(p.pressAt, p.receivedAt, p.phoneOffsetMs);
  return {
    pressId: p.pressId,
    studentId: p.studentId,
    sessionWordId: p.sessionWordId ?? null,
    receivedAt: p.receivedAt,
    startAt,
    fromPressAt,
    result: null,
    endedAt: null,
  };
}

/** Stop the timer with its result. Only the first result counts. */
export function finishTimer(t: AnswerTimer, result: TimerResult, at: number): AnswerTimer {
  if (t.result) return t;
  return { ...t, result, endedAt: at };
}

export function timerState(t: AnswerTimer, now: number): TimerState {
  if (t.result && t.endedAt !== null) {
    return { kind: "result", result: t.result, elapsedMs: Math.max(0, t.endedAt - t.startAt) };
  }
  if (now - t.startAt >= NO_RESULT_MS) return { kind: "no_result" };
  return { kind: "running", elapsedMs: Math.max(0, now - t.startAt) };
}

/** 4834 → "4.8 s" */
export function formatSeconds(ms: number): string {
  return `${(Math.max(0, ms) / 1000).toFixed(1)} s`;
}

export const RESULT_LABEL: Record<TimerResult, string> = {
  correct: "Correct",
  wrong: "Wrong",
  review: "Review",
  not_graded: "Not graded",
};

/** Two short lines for the learner's card, and one line for screen readers. */
export function timerLines(s: TimerState): { status: string; time: string; spoken: string } {
  if (s.kind === "running") {
    const time = formatSeconds(s.elapsedMs);
    return { status: "Answering", time, spoken: `Answering ${time}` };
  }
  if (s.kind === "no_result") return { status: "No result", time: "", spoken: "No result" };
  const label = RESULT_LABEL[s.result];
  const time = formatSeconds(s.elapsedMs);
  return { status: label, time, spoken: `${label} · ${time}` };
}

/** One line, e.g. "Answering 2.4 s", "Correct · 4.8 s", "No result". */
export function timerLabel(s: TimerState): string {
  return timerLines(s).spoken;
}

type AttemptLike = {
  student_id?: string | null;
  session_word_id?: string | null;
  graded_by?: string | null;
  is_correct?: boolean | null;
  needs_review?: boolean | null;
};

/**
 * Is this word_attempts row (Realtime insert / update) the result of the
 * timer's press? Only a voice grade (graded_by 'auto') for the same learner
 * and word: hand grades, "Missed" and "Skipped" never stop a timer.
 */
export function attemptEndsTimer(t: AnswerTimer, a: AttemptLike): boolean {
  if (t.result) return false;
  if (a.student_id !== t.studentId || a.graded_by !== "auto") return false;
  if (t.sessionWordId && a.session_word_id && a.session_word_id !== t.sessionWordId) return false;
  return true;
}

export function resultFromAttempt(a: AttemptLike): TimerResult {
  if (a.needs_review) return "review";
  return a.is_correct ? "correct" : "wrong";
}

/** answer_timings.result → timer result ("error" / "no_word": the answer wasn't graded). */
export function resultFromTiming(result: string | null | undefined): TimerResult | null {
  switch (result) {
    case "correct":
    case "wrong":
    case "review":
      return result;
    case "error":
    case "no_word":
      return "not_graded";
    default:
      return null;
  }
}
