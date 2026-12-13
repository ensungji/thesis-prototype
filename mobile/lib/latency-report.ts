// mobile/lib/latency-report.ts
// Answer timing in the teacher's review screen, analytics and reports
// (Phase 3c). Only firmware v8.0 answers have timing; anything missing shows
// "—" (screens) or an empty cell (CSV).
//
//   - the breakdown of one try (answer_timing_metrics row)
//   - the NEXT / BACK / ANSWER counts of one word (word_button_counts row)
//   - get_latency_summary → rows for the Analytics tab and the PDF
//   - the new CSV columns (appended after the existing ones), with their
//     data dictionary text
//
// Pure: no imports, so node --test can run it.

/** One row of answer_timing_metrics (the columns used here). */
export type TryTiming = {
  press_id?: string | null;
  answer_attempt_id?: string | null;
  session_id?: string | null;
  is_test?: boolean | null;
  clock_synced?: boolean | null;
  firmware_version?: string | null;
  audio_duration_ms?: number | null;
  [key: string]: unknown;
};

/** One row of word_button_counts. */
export type ButtonCounts = {
  session_word_id: string;
  student_id: string;
  next_presses: number;
  back_presses: number;
  edge_presses?: number | null;
  page_changes?: number | null;
  answer_taps?: number | null;
  answer_holds?: number | null;
};

const n = (v: unknown): number | null => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

/** The clock-corrected value when there is one, else the raw one. */
export function corrected(t: TryTiming | null | undefined, base: string): number | null {
  if (!t) return null;
  return n(t[base.replace(/_ms$/, "_corrected_ms")]) ?? n(t[base]);
}

/** "2.4 s", "860 ms", or "—". Negative times (clock trouble) show as "—". */
export function fmtMs(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v) || v < 0) return "—";
  return v >= 1000 ? `${(v / 1000).toFixed(1)} s` : `${Math.round(v)} ms`;
}

export type BreakdownPart = { key: string; label: string; ms: number | null };

/** The review screen's breakdown of one try, in order. */
export function tryBreakdown(t: TryTiming | null | undefined): BreakdownPart[] {
  return [
    { key: "recording", label: "Recording", ms: n(t?.recording_ms) },
    { key: "upload", label: "Upload", ms: n(t?.upload_tail_ms) },
    { key: "backend", label: "Server", ms: n(t?.backend_ms) },
    { key: "groq", label: "Groq", ms: n(t?.stt_ms) },
    { key: "verdict", label: "Answer → verdict", ms: corrected(t, "answer_to_verdict_app_ms") },
    { key: "feedback", label: "Press → feedback", ms: n(t?.press_to_feedback_ms) },
  ];
}

/** One line for a try: "Recording 1.8 s · Upload 120 ms · …", or "Timing —" without any. */
export function breakdownText(t: TryTiming | null | undefined): string {
  const parts = tryBreakdown(t);
  if (parts.every((p) => p.ms == null)) return "Timing —";
  return parts.map((p) => `${p.label} ${fmtMs(p.ms)}`).join(" · ");
}

/** "NEXT 4 · BACK 2 · ANSWER 2 (+1 too short)", or "Buttons —" when not counted. */
export function buttonText(c: ButtonCounts | null | undefined): string {
  if (!c) return "Buttons —";
  const holds = n(c.answer_holds) ?? 0;
  const taps = n(c.answer_taps) ?? 0;
  return `NEXT ${c.next_presses} · BACK ${c.back_presses} · ANSWER ${holds}${taps ? ` (+${taps} too short)` : ""}`;
}

// ── get_latency_summary ──────────────────────────────────────────────────────

type Stat = { n?: number; median?: number | null; p90?: number | null };
export type LatencySummary = {
  session_id?: string;
  metrics?: Record<string, Stat>;
  students?: { student_id: string; metrics?: Record<string, Stat>; words_counted?: number; avg_next_per_word?: number | null; avg_back_per_word?: number | null }[];
  avg_next_per_word?: number | null;
  avg_back_per_word?: number | null;
};

export type SpeedRow = {
  verdictMedian: number | null;
  verdictP90: number | null;
  feedbackMedian: number | null;
  feedbackP90: number | null;
  groqMedian: number | null;
  wordToDotsMedian: number | null; // session only (commands go to devices, not students)
  avgNext: number | null;
  avgBack: number | null;
  answers: number; // timed answers (n of answer → verdict, or press → feedback)
};

function speedRow(m: Record<string, Stat> | undefined, avgNext: unknown, avgBack: unknown, withDots: boolean): SpeedRow {
  const s = (k: string) => m?.[k];
  return {
    verdictMedian: n(s("answer_to_verdict_app_ms")?.median),
    verdictP90: n(s("answer_to_verdict_app_ms")?.p90),
    feedbackMedian: n(s("press_to_feedback_ms")?.median),
    feedbackP90: n(s("press_to_feedback_ms")?.p90),
    groqMedian: n(s("stt_ms")?.median),
    wordToDotsMedian: withDots ? n(s("word_to_dots_ms")?.median) : null,
    avgNext: n(avgNext),
    avgBack: n(avgBack),
    answers: Math.max(n(s("answer_to_verdict_app_ms")?.n) ?? 0, n(s("press_to_feedback_ms")?.n) ?? 0),
  };
}

/** The session row and one row per student, from get_latency_summary. */
export function summaryRows(sum: LatencySummary | null | undefined): { session: SpeedRow; students: (SpeedRow & { studentId: string })[] } {
  const session = speedRow(sum?.metrics, sum?.avg_next_per_word, sum?.avg_back_per_word, true);
  const students = (sum?.students ?? []).map((st) => ({
    studentId: st.student_id,
    ...speedRow(st.metrics, st.avg_next_per_word, st.avg_back_per_word, false),
  }));
  return { session, students };
}

/** Does the summary hold any timing or button counts at all? */
export function hasLatency(sum: LatencySummary | null | undefined): boolean {
  const r = summaryRows(sum);
  return Object.keys(sum?.metrics ?? {}).length > 0 || r.session.avgNext != null || r.session.avgBack != null;
}

export const avg = (v: number | null) => (v == null ? "—" : v.toFixed(1));

// ── CSV (one row per try): new columns, appended after the existing ones ──────

/** A timestamp as ISO 8601 UTC with milliseconds; "" when missing. */
export function utcMs(v: unknown): string {
  if (v == null || v === "") return "";
  const t = Date.parse(String(v));
  return Number.isFinite(t) ? new Date(t).toISOString() : "";
}

type Cell = string | number | boolean | null;
type Col = { key: string; meaning: string; get: (t: TryTiming | null, c: ButtonCounts | null) => Cell };

const time = (key: string, field: string, what: string): Col => ({
  key, meaning: `${what} (UTC, ISO 8601 with milliseconds). Firmware v8.0 only.`, get: (t) => utcMs(t?.[field]),
});
const dur = (key: string, field: string, what: string): Col => ({
  key, meaning: `${what}, in milliseconds. Firmware v8.0 only.`, get: (t) => n(t?.[field]),
});

export const LATENCY_CSV_COLUMNS: Col[] = [
  { key: "try_press_id", meaning: "Id of this press (links the try to its timing row). Firmware v8.0 only.", get: (t) => (t?.press_id as string) ?? "" },
  { key: "try_firmware_version", meaning: "Firmware version of the device that sent this try (v8.0 and later report it).", get: (t) => (t?.firmware_version as string) ?? "" },
  { key: "try_clock_synced", meaning: "yes = the device's clock was set when it pressed ANSWER; no = press time missing or more than 24 h off (device times can't be trusted).",
    get: (t) => (t?.clock_synced == null ? "" : t.clock_synced ? "yes" : "no") },
  time("try_press_at_utc", "press_at", "T1: ANSWER pressed (device clock)"),
  time("try_press_seen_by_server_at_utc", "press_event_received_at", "T2: the server logged the press (server clock; about the end of the upload, as the gateway buffers it)"),
  time("try_press_seen_by_app_at_utc", "app_press_seen_at", "T3: the teacher's app showed the press (phone clock)"),
  time("try_release_at_utc", "release_at", "T4: ANSWER released, recording ends (device clock)"),
  time("try_upload_done_at_utc", "upload_done_at", "T5: the device finished sending the recording (device clock)"),
  time("try_function_received_at_utc", "function_received_at", "T6: grade-answer started (server clock; about the end of the upload)"),
  time("try_audio_received_at_utc", "audio_received_at", "The server had the whole recording (server clock)"),
  time("try_stt_started_at_utc", "stt_started_at", "T7: recording sent to Groq speech-to-text (server clock)"),
  time("try_stt_finished_at_utc", "stt_finished_at", "T8: Groq's transcript came back (server clock)"),
  time("try_result_saved_at_utc", "result_saved_at", "T9: the result was saved (server clock)"),
  time("try_result_seen_by_app_at_utc", "app_result_seen_at", "T10: the teacher's app showed the result (phone clock)"),
  time("try_device_result_at_utc", "device_result_at", "T11: the device played the result sound (device clock)"),
  dur("try_audio_duration_ms", "audio_duration_ms", "Length of the recording, from its WAV header"),
  dur("try_recording_ms", "recording_ms", "Recording: T4 − T1 (device clock)"),
  dur("try_upload_tail_ms", "upload_tail_ms", "Upload after release: T5 − T4 (device clock)"),
  dur("try_function_total_ms", "function_total_ms", "grade-answer total: T9 − T6 (server clock)"),
  dur("try_backend_ms", "backend_ms", "Server after the recording arrived: T9 − audio received (server clock)"),
  dur("try_groq_ms", "stt_ms", "Groq speech-to-text: T8 − T7 (server clock)"),
  dur("try_answer_to_verdict_device_ms", "answer_to_verdict_device_ms", "Answer to verdict on the device: T11 − T4 (device clock)"),
  dur("try_press_to_feedback_ms", "press_to_feedback_ms", "Press to result sound: T11 − T1 (device clock)"),
  dur("try_press_to_server_ms", "press_to_server_ms", "Press to server: T2 − T1, raw (device and server clocks)"),
  dur("try_press_to_server_corrected_ms", "press_to_server_corrected_ms", "Press to server: T2 − T1, clock-corrected"),
  dur("try_press_to_app_ms", "press_to_dashboard_ms", "Press to the app showing it: T3 − T1, raw (device and phone clocks)"),
  dur("try_press_to_app_corrected_ms", "press_to_dashboard_corrected_ms", "Press to the app showing it: T3 − T1, clock-corrected"),
  dur("try_result_to_app_ms", "result_to_dashboard_ms", "Result saved to the app showing it: T10 − T9, raw (server and phone clocks)"),
  dur("try_result_to_app_corrected_ms", "result_to_dashboard_corrected_ms", "Result saved to the app showing it: T10 − T9, clock-corrected"),
  dur("try_answer_to_verdict_ms", "answer_to_verdict_app_ms", "Answer to verdict in the app: T10 − T4, raw (device and phone clocks)"),
  dur("try_answer_to_verdict_corrected_ms", "answer_to_verdict_app_corrected_ms", "Answer to verdict in the app: T10 − T4, clock-corrected (the figure the review screen shows)"),
  dur("try_press_to_verdict_ms", "press_to_verdict_app_ms", "Press to verdict in the app: T10 − T1, raw"),
  dur("try_press_to_verdict_corrected_ms", "press_to_verdict_app_corrected_ms", "Press to verdict in the app: T10 − T1, clock-corrected"),
  dur("try_device_clock_offset_ms", "device_clock_offset_ms", "Device clock offset used for the correction (server − device)"),
  dur("try_device_clock_error_ms", "device_clock_error_ms", "Its error margin (half the round trip of that clock sync)"),
  dur("try_phone_clock_offset_ms", "phone_clock_offset_ms", "Phone clock offset used for the correction (server − phone)"),
  dur("try_phone_clock_error_ms", "phone_clock_error_ms", "Its error margin (half the round trip of that clock sync)"),
  { key: "word_next_presses", meaning: "NEXT presses while this word was on the student's device (all tries; repeats on each try row). Firmware v8.0 only.", get: (_t, c) => n(c?.next_presses) },
  { key: "word_back_presses", meaning: "BACK presses on this word.", get: (_t, c) => n(c?.back_presses) },
  { key: "word_edge_presses", meaning: "NEXT / BACK presses at the first or last part (nothing to move to).", get: (_t, c) => n(c?.edge_presses) },
  { key: "word_page_changes", meaning: "Real part changes (a word longer than 5 letters).", get: (_t, c) => n(c?.page_changes) },
  { key: "word_answer_holds", meaning: "ANSWER held and sent as an answer.", get: (_t, c) => n(c?.answer_holds) },
  { key: "word_answer_taps", meaning: "ANSWER tapped too short, or tapped while the device was busy (not sent).", get: (_t, c) => n(c?.answer_taps) },
];

/** The new cells for one CSV row (empty when there is no timing / no counts). */
export function latencyCells(t: TryTiming | null, c: ButtonCounts | null): Record<string, Cell> {
  const out: Record<string, Cell> = {};
  for (const col of LATENCY_CSV_COLUMNS) {
    const v = col.get(t, c);
    out[col.key] = v == null ? "" : v;
  }
  return out;
}

/** "How it is calculated" rows for the PDF data dictionary. */
export const LATENCY_DEFINITIONS: [string, string][] = [
  ["Answer → verdict", "T10 − T4: from the learner releasing ANSWER to the result showing in the teacher's app. Uses the clock-corrected value (device and phone clocks set to the server's with their nearest clock sync), the raw value when no sync exists."],
  ["Press → feedback", "T11 − T1: from pressing ANSWER to the device's result sound. One clock (the device's), no correction needed."],
  ["Groq time", "T8 − T7: Groq speech-to-text, on the server clock."],
  ["Recording / Upload / Server", "T4 − T1 (holding ANSWER), T5 − T4 (sending the rest after release), T9 − audio received (grading after the recording arrived)."],
  ["Word → dots", "C4 − C1: from the teacher's app sending a word to the device's dots being up, clock-corrected. Session only: words go to devices, not to one student."],
  ["Median / p90", "The middle value and the 90th percentile (9 in 10 answers were this fast or faster), over the timed answers. Answers without timing (firmware before v8.0) are left out, never counted as 0."],
  ["Average NEXT / BACK per word", "Mean button presses per word on the device, over the words that have counts (firmware v8.0)."],
  ["Time columns", "The existing time columns (answered_at, try_time, session times) are Asia/Manila time to the second. The new *_utc columns are UTC (ISO 8601, e.g. 2026-12-13T05:52:20.148Z) with milliseconds, because latency needs them."],
];
