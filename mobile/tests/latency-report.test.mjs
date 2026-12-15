// Unit tests for lib/latency-report.ts (Phase 3c: timing in teacher reports).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  corrected, fmtMs, tryBreakdown, breakdownText, buttonText, summaryRows, hasLatency, utcMs,
  latencyCells, LATENCY_CSV_COLUMNS, LATENCY_DEFINITIONS,
} from "../lib/latency-report.ts";

const timing = {
  press_id: "0a1b2c3d-0000-4000-8000-000000000001",
  firmware_version: "8.0",
  clock_synced: true,
  press_at: "2026-12-13T05:52:20.148341+00:00",
  release_at: "2026-12-13T05:52:22.000+00:00",
  device_result_at: "2026-12-13T05:52:25.000+00:00",
  recording_ms: 1852,
  upload_tail_ms: 120,
  backend_ms: 1300,
  stt_ms: 640,
  answer_to_verdict_app_ms: 3400,
  answer_to_verdict_app_corrected_ms: 2900,
  press_to_feedback_ms: 4852,
  audio_duration_ms: 1850,
};

test("corrected value first, raw when there's no correction", () => {
  assert.equal(corrected(timing, "answer_to_verdict_app_ms"), 2900);
  assert.equal(corrected({ answer_to_verdict_app_ms: 3400 }, "answer_to_verdict_app_ms"), 3400);
  assert.equal(corrected(null, "answer_to_verdict_app_ms"), null);
});

test("breakdown of a v8.0 try; v7.9 (no timing) shows Timing —", () => {
  assert.deepEqual(tryBreakdown(timing).map((p) => [p.label, p.ms]), [
    ["Recording", 1852], ["Upload", 120], ["Server", 1300], ["Groq", 640], ["Answer → verdict", 2900], ["Press → feedback", 4852],
  ]);
  assert.equal(breakdownText(timing), "Recording 1.9 s · Upload 120 ms · Server 1.3 s · Groq 640 ms · Answer → verdict 2.9 s · Press → feedback 4.9 s");
  assert.equal(breakdownText(null), "Timing —");
  assert.equal(breakdownText({ press_id: "x" }), "Timing —");
  // a part missing (e.g. telemetry not in yet) is "—", the rest still shows
  assert.match(breakdownText({ stt_ms: 500 }), /Recording — · Upload — · Server — · Groq 500 ms/);
});

test("fmtMs: negative (clock trouble) and missing are —", () => {
  assert.equal(fmtMs(-5), "—");
  assert.equal(fmtMs(null), "—");
  assert.equal(fmtMs(999), "999 ms");
  assert.equal(fmtMs(1000), "1.0 s");
});

test("button counts: NEXT / BACK / ANSWER (+ too short); none → Buttons —", () => {
  const c = { session_word_id: "w", student_id: "s", next_presses: 4, back_presses: 2, answer_holds: 2, answer_taps: 1 };
  assert.equal(buttonText(c), "NEXT 4 · BACK 2 · ANSWER 2 (+1 too short)");
  assert.equal(buttonText({ ...c, answer_taps: 0 }), "NEXT 4 · BACK 2 · ANSWER 2");
  assert.equal(buttonText(null), "Buttons —");
});

test("get_latency_summary → session row (with word → dots) and student rows (without)", () => {
  const sum = {
    metrics: {
      answer_to_verdict_app_ms: { n: 12, median: 2900, p90: 4100 },
      press_to_feedback_ms: { n: 11, median: 4800, p90: 6000 },
      stt_ms: { n: 12, median: 640, p90: 800 },
      word_to_dots_ms: { n: 30, median: 520, p90: 700 },
    },
    students: [{ student_id: "s1", metrics: { answer_to_verdict_app_ms: { n: 6, median: 2800, p90: 3900 } }, avg_next_per_word: 1.5, avg_back_per_word: 0.25 }],
    avg_next_per_word: 1.2,
    avg_back_per_word: null,
  };
  const r = summaryRows(sum);
  assert.deepEqual(r.session, {
    verdictMedian: 2900, verdictP90: 4100, feedbackMedian: 4800, feedbackP90: 6000, groqMedian: 640,
    wordToDotsMedian: 520, avgNext: 1.2, avgBack: null, answers: 12,
  });
  assert.equal(r.students[0].studentId, "s1");
  assert.equal(r.students[0].verdictMedian, 2800);
  assert.equal(r.students[0].wordToDotsMedian, null);
  assert.equal(r.students[0].feedbackMedian, null);
  assert.equal(hasLatency(sum), true);
  assert.equal(hasLatency({ metrics: {}, students: [], avg_next_per_word: null, avg_back_per_word: null }), false);
  assert.equal(hasLatency(null), false);
});

test("UTC timestamps: ISO 8601 with milliseconds; missing → empty", () => {
  assert.equal(utcMs("2026-12-13T05:52:20.148341+00:00"), "2026-12-13T05:52:20.148Z");
  assert.equal(utcMs("2026-12-13 13:52:20.5+08"), "2026-12-13T05:52:20.500Z");
  assert.equal(utcMs(null), "");
  assert.equal(utcMs("junk"), "");
});

test("new CSV columns: timestamps end in _utc; a v7.9 try and a word without counts give empty cells", () => {
  const keys = LATENCY_CSV_COLUMNS.map((c) => c.key);
  assert.equal(new Set(keys).size, keys.length);
  for (const k of keys.filter((k) => /_at/.test(k))) assert.match(k, /_at_utc$/, k);
  assert.equal(keys.filter((k) => k.endsWith("_utc")).length, 12); // T1–T11 + audio received
  const filled = latencyCells(timing, { session_word_id: "w", student_id: "s", next_presses: 3, back_presses: 1, answer_holds: 1, answer_taps: 0 });
  assert.equal(filled.try_press_at_utc, "2026-12-13T05:52:20.148Z");
  assert.equal(filled.try_answer_to_verdict_corrected_ms, 2900);
  assert.equal(filled.try_clock_synced, "yes");
  assert.equal(filled.try_firmware_version, "8.0");
  assert.equal(filled.word_next_presses, 3);
  assert.equal(filled.word_answer_taps, 0);
  const empty = latencyCells(null, null);
  assert.ok(Object.values(empty).every((v) => v === ""), "all empty");
  assert.deepEqual(Object.keys(empty), keys);
  for (const c of LATENCY_CSV_COLUMNS) assert.ok(c.meaning.length > 10, `meaning for ${c.key}`);
});

test("dictionary says which time columns are Manila and which are UTC with ms", () => {
  const t = LATENCY_DEFINITIONS.find(([k]) => k === "Time columns")[1];
  assert.match(t, /Asia\/Manila/);
  assert.match(t, /UTC/);
  assert.match(t, /milliseconds/);
});

// The existing CSV columns must stay exactly as they were, in the same order;
// the new ones come after them
const OLD_COLUMNS = [
  "session_name", "session_type", "session_purpose", "session_status", "session_started_at", "session_finished_at",
  "session_reviewed_at", "activity_name", "activity_author", "student", "group", "word", "word_length", "word_length_group",
  "word_position", "words_in_session", "hold_time_s", "answered_at", "device_used", "heard_text", "confidence", "final_result",
  "is_correct", "needs_review", "tries", "response_time_ms", "response_time_s", "graded_by", "original_result", "original_grader",
  "regraded_by", "regraded_at", "late_answer", "recording_saved", "try_number", "try_time", "try_heard_text", "try_result",
  "try_confidence", "try_response_time_ms", "try_response_time_s", "try_device", "try_late", "try_recording_saved",
];

test("report CSV: the existing columns are unchanged and first; the new ones are appended", () => {
  const src = readFileSync(new URL("../lib/report-data.ts", import.meta.url), "utf8");
  const block = src.slice(src.indexOf("export const CSV_COLUMNS"), src.indexOf("\n];", src.indexOf("export const CSV_COLUMNS")));
  const keys = [...block.matchAll(/\{ key: "([a-z0-9_]+)"/g)].map((m) => m[1]);
  assert.deepEqual(keys, OLD_COLUMNS);
  const tail = block.slice(block.lastIndexOf('key: "try_recording_saved"'));
  assert.match(tail, /\.\.\.LATENCY_CSV_COLUMNS\.map/);
  // and no new key reuses an old name
  for (const c of LATENCY_CSV_COLUMNS) assert.ok(!OLD_COLUMNS.includes(c.key), c.key);
});
