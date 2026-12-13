// mobile/lib/latency-data.ts
// Admin → Latency: what the numbers mean, the LT pass/fail targets, and the
// raw trials for the table and the CSV (Appendix E).
//
// Rows come from get_latency_stats / get_latency_command_trials /
// get_latency_answer_trials (migrations 30 and 33). Warm-up answers never
// get a timing row (their press id isn't a uuid), so nothing here has to
// leave them out.
//
// Pure: no imports, so node --test can run it.

export type StatRow = {
  metric: string;
  n: number;
  mean: number | null;
  median: number | null;
  p90: number | null;
  min: number | null;
  max: number | null;
  sd: number | null;
};

type MetricInfo = { label: string; formula: string; group: "word" | "answer" | "device" | "server" | "phone" };

export const METRICS: Record<string, MetricInfo> = {
  word_to_dots_ms: { label: "Word to dots", formula: "C4 − C1", group: "word" },
  word_to_dots_corrected_ms: { label: "Word to dots (clock-corrected)", formula: "C4 − C1", group: "word" },
  app_to_server_ms: { label: "App to server", formula: "C2 − C1", group: "word" },
  app_to_server_corrected_ms: { label: "App to server (corrected)", formula: "C2 − C1", group: "word" },
  command_delivery_ms: { label: "Command delivery", formula: "C3 − C2", group: "word" },
  command_delivery_corrected_ms: { label: "Command delivery (corrected)", formula: "C3 − C2", group: "word" },
  send_to_dots_ms: { label: "Server to dots", formula: "C4 − C2", group: "word" },
  send_to_dots_corrected_ms: { label: "Server to dots (corrected)", formula: "C4 − C2", group: "word" },
  dots_raise_ms: { label: "Dots raise", formula: "C4 − C3", group: "device" },
  answer_to_verdict_app_ms: { label: "Answer to verdict (app)", formula: "T10 − T4", group: "answer" },
  answer_to_verdict_app_corrected_ms: { label: "Answer to verdict (app, corrected)", formula: "T10 − T4", group: "answer" },
  press_to_verdict_app_ms: { label: "Press to verdict (app)", formula: "T10 − T1", group: "answer" },
  press_to_verdict_app_corrected_ms: { label: "Press to verdict (app, corrected)", formula: "T10 − T1", group: "answer" },
  answer_to_verdict_device_ms: { label: "Answer to verdict (device)", formula: "T11 − T4", group: "device" },
  press_to_feedback_ms: { label: "Press to result sound", formula: "T11 − T1", group: "device" },
  recording_ms: { label: "Recording", formula: "T4 − T1", group: "device" },
  upload_tail_ms: { label: "Upload tail", formula: "T5 − T4", group: "device" },
  audio_duration_ms: { label: "Audio length", formula: "WAV header", group: "server" },
  stt_ms: { label: "Groq speech-to-text", formula: "T8 − T7", group: "server" },
  backend_ms: { label: "Server after audio", formula: "T9 − audio in", group: "server" },
  function_total_ms: { label: "grade-answer total", formula: "T9 − T6", group: "server" },
  press_to_server_ms: { label: "Press to server", formula: "T2 − T1", group: "server" },
  press_to_server_corrected_ms: { label: "Press to server (corrected)", formula: "T2 − T1", group: "server" },
  press_to_dashboard_ms: { label: "Press to app", formula: "T3 − T1", group: "phone" },
  press_to_dashboard_corrected_ms: { label: "Press to app (corrected)", formula: "T3 − T1", group: "phone" },
  result_to_dashboard_ms: { label: "Result to app", formula: "T10 − T9", group: "phone" },
  result_to_dashboard_corrected_ms: { label: "Result to app (corrected)", formula: "T10 − T9", group: "phone" },
};

const GROUP_ORDER = ["word", "answer", "device", "server", "phone"];
const KEYS = Object.keys(METRICS);

/** Known metrics in a sensible order (by group, then as listed), unknown ones last. */
export function sortStats(rows: StatRow[]): StatRow[] {
  const rank = (m: string) => {
    const i = KEYS.indexOf(m);
    return i < 0 ? 1e6 : GROUP_ORDER.indexOf(METRICS[m].group) * 1000 + i;
  };
  return [...rows].sort((a, b) => rank(a.metric) - rank(b.metric) || a.metric.localeCompare(b.metric));
}

export type TargetStatus = "pass" | "fail" | "no_data";
export type TargetCheck = {
  id: "LT-word" | "LT-answer" | "LT-max";
  label: string;
  rule: string;
  metric: string | null; // the metric judged
  corrected: boolean;
  value: number | null;
  n: number;
  status: TargetStatus;
};

const num = (v: unknown): number | null => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

// The clock-corrected value when there is one (it removes the phone/device
// clock difference), else the raw one
function pick(stats: StatRow[], base: string): { row: StatRow | null; corrected: boolean } {
  const c = stats.find((s) => s.metric === base.replace(/_ms$/, "_corrected_ms") && Number(s.n) > 0);
  if (c) return { row: c, corrected: true };
  const r = stats.find((s) => s.metric === base && Number(s.n) > 0);
  return { row: r ?? null, corrected: false };
}

/** The LT targets: word→dots median ≤ 1 s; answer→verdict median ≤ 5 s; no trial over 10 s. */
export function evaluateTargets(stats: StatRow[]): TargetCheck[] {
  const w = pick(stats, "word_to_dots_ms");
  const a = pick(stats, "answer_to_verdict_app_ms");
  const check = (id: TargetCheck["id"], label: string, rule: string, p: typeof w, field: "median" | "max", limit: number): TargetCheck => {
    const value = p.row ? num(p.row[field]) : null;
    return {
      id, label, rule,
      metric: p.row?.metric ?? null,
      corrected: p.corrected,
      value,
      n: p.row ? Number(p.row.n) : 0,
      status: value == null ? "no_data" : value <= limit ? "pass" : "fail",
    };
  };
  return [
    check("LT-word", "Word to dots", "median ≤ 1,000 ms (C4 − C1)", w, "median", 1000),
    check("LT-answer", "Answer to verdict", "median ≤ 5,000 ms (T10 − T4)", a, "median", 5000),
    check("LT-max", "Slowest answer", "no trial > 10,000 ms (T10 − T4)", a, "max", 10000),
  ];
}

export function formatMs(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "–";
  return Math.abs(v) >= 10000 ? `${(v / 1000).toFixed(1)} s` : `${Math.round(v).toLocaleString("en-US")} ms`;
}

// ── raw trials ────────────────────────────────────────────────────────────────

export type Row = Record<string, unknown>;

export type Trial = {
  kind: "word" | "answer";
  session_id: string | null;
  trial_no: number;
  at: string; // created_at of the first part (word sent, or the answer)
  cmd: Row | null; // command_latency_metrics row (word sent)
  ans: Row | null; // answer_timing_metrics row
};

const str = (v: unknown) => (v == null ? null : String(v));
const time = (v: unknown) => (v ? Date.parse(String(v)) : NaN);

/**
 * One list of trials. An answer is joined to the word that was up when it
 * came: same session and session word, the newest one sent before it (a
 * full-loop trial = word + answer in one row). Other words stay word trials.
 * Numbered 1, 2, … per session (so per device in a two-device run), by time.
 */
export function mergeTrials(commands: Row[], answers: Row[]): Trial[] {
  const used = new Set<number>();
  const out: Trial[] = [];
  const cmds = commands.map((c, i) => ({ c, i, t: time(c.created_at) })).sort((x, y) => x.t - y.t);
  for (const a of answers) {
    const at = time(a.created_at);
    let best: (typeof cmds)[number] | null = null;
    for (const x of cmds) {
      if (used.has(x.i) || x.t > at) continue;
      if (str(x.c.session_id) !== str(a.session_id) || !a.session_word_id || str(x.c.session_word_id) !== str(a.session_word_id)) continue;
      if (!best || x.t >= best.t) best = x;
    }
    if (best) used.add(best.i);
    out.push({ kind: "answer", session_id: str(a.session_id), trial_no: 0, at: String(best?.c.created_at ?? a.created_at), cmd: best?.c ?? null, ans: a });
  }
  for (const x of cmds) {
    if (!used.has(x.i)) out.push({ kind: "word", session_id: str(x.c.session_id), trial_no: 0, at: String(x.c.created_at), cmd: x.c, ans: null });
  }
  out.sort((x, y) => (x.session_id ?? "").localeCompare(y.session_id ?? "") || time(x.at) - time(y.at));
  const counter = new Map<string, number>();
  for (const tr of out) {
    const k = tr.session_id ?? "";
    const n = (counter.get(k) ?? 0) + 1;
    counter.set(k, n);
    tr.trial_no = n;
  }
  out.sort((x, y) => time(x.at) - time(y.at));
  return out;
}

/** The value shown / exported for a trial (answer row first, then the word's). */
export function trialValue(tr: Trial, key: string): unknown {
  if (tr.ans && tr.ans[key] != null) return tr.ans[key];
  if (tr.cmd && tr.cmd[key] != null) return tr.cmd[key];
  return null;
}

// Appendix E columns, in order. [csv name, where it comes from]
const CSV_COLUMNS: [string, (tr: Trial) => unknown][] = [
  ["trial_no", (tr) => tr.trial_no],
  ["kind", (tr) => tr.kind],
  ["session_id", (tr) => tr.session_id],
  ["test_type", (tr) => trialValue(tr, "latency_test_type")],
  ["is_test", (tr) => trialValue(tr, "is_test")],
  ["device_code", (tr) => trialValue(tr, "device_code")],
  ["firmware_version", (tr) => tr.ans?.firmware_version ?? null],
  ["active_devices", (tr) => trialValue(tr, "active_devices")],
  ["rssi_dbm", (tr) => trialValue(tr, "rssi_dbm")],
  ["student_code", (tr) => tr.ans?.student_code ?? null],
  ["word", (tr) => trialValue(tr, "word")],
  ["word_length", (tr) => trialValue(tr, "word_length")],
  ["chunk", (tr) => tr.cmd?.chunk ?? null],
  ["audio_duration_ms", (tr) => tr.ans?.audio_duration_ms ?? null],
  ["result", (tr) => tr.ans?.result ?? null],
  ["press_id", (tr) => tr.ans?.press_id ?? null],
  ["command_id", (tr) => tr.cmd?.command_id ?? null],
  ["c1_app_sent_at", (tr) => tr.cmd?.app_sent_at ?? null],
  ["c2_server_at", (tr) => tr.cmd?.created_at ?? null],
  ["c3_device_received_at", (tr) => tr.cmd?.device_received_at ?? null],
  ["c4_displayed_at", (tr) => tr.cmd?.displayed_at ?? null],
  ["t1_press_at", (tr) => tr.ans?.press_at ?? null],
  ["t2_press_event_received_at", (tr) => tr.ans?.press_event_received_at ?? null],
  ["t3_app_press_seen_at", (tr) => tr.ans?.app_press_seen_at ?? null],
  ["t4_release_at", (tr) => tr.ans?.release_at ?? null],
  ["t5_upload_done_at", (tr) => tr.ans?.upload_done_at ?? null],
  ["t6_function_received_at", (tr) => tr.ans?.function_received_at ?? null],
  ["audio_received_at", (tr) => tr.ans?.audio_received_at ?? null],
  ["t7_stt_started_at", (tr) => tr.ans?.stt_started_at ?? null],
  ["t8_stt_finished_at", (tr) => tr.ans?.stt_finished_at ?? null],
  ["t9_result_saved_at", (tr) => tr.ans?.result_saved_at ?? null],
  ["t10_app_result_seen_at", (tr) => tr.ans?.app_result_seen_at ?? null],
  ["t11_device_result_at", (tr) => tr.ans?.device_result_at ?? null],
  ...[
    "word_to_dots_ms", "word_to_dots_corrected_ms", "app_to_server_ms", "app_to_server_corrected_ms",
    "command_delivery_ms", "command_delivery_corrected_ms", "send_to_dots_ms", "send_to_dots_corrected_ms", "dots_raise_ms",
  ].map((k): [string, (tr: Trial) => unknown] => [k, (tr) => tr.cmd?.[k] ?? null]),
  ...[
    "answer_to_verdict_app_ms", "answer_to_verdict_app_corrected_ms", "press_to_verdict_app_ms", "press_to_verdict_app_corrected_ms",
    "answer_to_verdict_device_ms", "press_to_feedback_ms", "recording_ms", "upload_tail_ms", "stt_ms", "backend_ms",
    "function_total_ms", "press_to_server_ms", "press_to_server_corrected_ms", "press_to_dashboard_ms",
    "press_to_dashboard_corrected_ms", "result_to_dashboard_ms", "result_to_dashboard_corrected_ms", "clock_synced",
  ].map((k): [string, (tr: Trial) => unknown] => [k, (tr) => tr.ans?.[k] ?? null]),
  ["device_clock_offset_ms", (tr) => trialValue(tr, "device_clock_offset_ms")],
  ["device_clock_error_ms", (tr) => trialValue(tr, "device_clock_error_ms")],
  ["phone_clock_offset_ms", (tr) => trialValue(tr, "phone_clock_offset_ms")],
  ["phone_clock_error_ms", (tr) => trialValue(tr, "phone_clock_error_ms")],
];

export const TRIAL_CSV_HEADER = CSV_COLUMNS.map(([k]) => k);

type Cell = string | number | boolean | null;
const cell = (v: unknown): Cell =>
  v == null ? null : typeof v === "number" || typeof v === "boolean" ? v : typeof v === "object" ? JSON.stringify(v) : String(v);

export function trialCsvRows(trials: Trial[]): Cell[][] {
  return trials.map((tr) => CSV_COLUMNS.map(([, get]) => cell(get(tr))));
}
