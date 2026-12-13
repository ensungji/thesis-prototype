// Unit tests for lib/latency-data.ts (targets, trials merge, CSV).
import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluateTargets, sortStats, mergeTrials, trialCsvRows, TRIAL_CSV_HEADER, formatMs } from "../lib/latency-data.ts";

const stat = (metric, n, median, max) => ({ metric, n, mean: median, median, p90: max, min: 0, max, sd: 1 });

test("targets use the clock-corrected metric when it has data, else the raw one", () => {
  const t = evaluateTargets([
    stat("word_to_dots_ms", 30, 1200, 1500),
    stat("word_to_dots_corrected_ms", 30, 800, 950),
    stat("answer_to_verdict_app_ms", 30, 4200, 9000),
    stat("answer_to_verdict_app_corrected_ms", 0, null, null),
  ]);
  assert.deepEqual(t.map((x) => [x.id, x.metric, x.corrected, x.value, x.status]), [
    ["LT-word", "word_to_dots_corrected_ms", true, 800, "pass"],
    ["LT-answer", "answer_to_verdict_app_ms", false, 4200, "pass"],
    ["LT-max", "answer_to_verdict_app_ms", false, 9000, "pass"],
  ]);
});

test("targets fail above the limit (equal passes); nothing → no_data", () => {
  const t = evaluateTargets([stat("word_to_dots_ms", 3, 1000, 1001), stat("answer_to_verdict_app_ms", 3, 5001, 10001)]);
  assert.deepEqual(t.map((x) => x.status), ["pass", "fail", "fail"]);
  assert.deepEqual(evaluateTargets([]).map((x) => x.status), ["no_data", "no_data", "no_data"]);
});

test("stats sort: word metrics first, unknown last", () => {
  const s = sortStats([stat("zzz", 1, 1, 1), stat("stt_ms", 1, 1, 1), stat("word_to_dots_ms", 1, 1, 1)]);
  assert.deepEqual(s.map((x) => x.metric), ["word_to_dots_ms", "stt_ms", "zzz"]);
});

test("merge: an answer joins the newest word sent before it (same session + word); others stay word trials", () => {
  const cmd = (id, sess, sw, at) => ({ command_id: id, session_id: sess, session_word_id: sw, created_at: at, word: "CAT", word_to_dots_ms: 500 });
  const ans = (id, sess, sw, at) => ({ press_id: id, session_id: sess, session_word_id: sw, created_at: at, answer_to_verdict_app_ms: 3000, result: "correct" });
  const trials = mergeTrials(
    [cmd("c1", "S", "w1", "2026-12-13T10:00:00Z"), cmd("c2", "S", "w1", "2026-12-13T10:00:10Z"),
     cmd("c3", "S", "w2", "2026-12-13T10:00:20Z"), cmd("c4", "T", "w1", "2026-12-13T10:00:11Z")],
    [ans("p1", "S", "w1", "2026-12-13T10:00:12Z"), ans("p2", "S", "w9", "2026-12-13T10:00:30Z")],
  );
  const byPress = Object.fromEntries(trials.filter((t) => t.ans).map((t) => [t.ans.press_id, t]));
  assert.equal(byPress.p1.cmd.command_id, "c2"); // newest before, same session
  assert.equal(byPress.p2.cmd, null);
  assert.deepEqual(trials.filter((t) => t.kind === "word").map((t) => t.cmd.command_id).sort(), ["c1", "c3", "c4"]);
  // numbered per session by time: S → c1(1), c2+p1(2), c3(3), p2(4); T → c4(1)
  const s = trials.filter((t) => t.session_id === "S").map((t) => [t.trial_no, t.cmd?.command_id ?? t.ans.press_id]);
  assert.deepEqual(s, [[1, "c1"], [2, "c2"], [3, "c3"], [4, "p2"]]);
  assert.equal(trials.find((t) => t.session_id === "T").trial_no, 1);
});

test("CSV rows line up with the header; C and T times in their columns", () => {
  const [tr] = mergeTrials(
    [{ command_id: "c1", session_id: "S", session_word_id: "w", created_at: "2026-12-13T10:00:00Z", app_sent_at: "2026-12-13T09:59:59.9Z",
       displayed_at: "2026-12-13T10:00:00.4Z", word: "CAT", word_length: 3, word_to_dots_ms: 500, device_code: "DOTS-0001", latency_test_type: "full" }],
    [{ press_id: "p1", session_id: "S", session_word_id: "w", created_at: "2026-12-13T10:00:05Z", release_at: "2026-12-13T10:00:03Z",
       result: "correct", answer_to_verdict_app_ms: 2500, audio_duration_ms: 1200, active_devices: 1, firmware_version: "8.0" }],
  );
  const [row] = trialCsvRows([tr]);
  assert.equal(row.length, TRIAL_CSV_HEADER.length);
  const get = (k) => row[TRIAL_CSV_HEADER.indexOf(k)];
  assert.equal(get("kind"), "answer");
  assert.equal(get("test_type"), "full");
  assert.equal(get("c1_app_sent_at"), "2026-12-13T09:59:59.9Z");
  assert.equal(get("c4_displayed_at"), "2026-12-13T10:00:00.4Z");
  assert.equal(get("t4_release_at"), "2026-12-13T10:00:03Z");
  assert.equal(get("word_to_dots_ms"), 500);
  assert.equal(get("answer_to_verdict_app_ms"), 2500);
  assert.equal(get("result"), "correct");
  assert.equal(get("device_code"), "DOTS-0001");
  assert.equal(get("student_code"), null);
});

test("formatMs", () => {
  assert.equal(formatMs(null), "–");
  assert.equal(formatMs(812.4), "812 ms");
  assert.equal(formatMs(4999), "4,999 ms");
  assert.equal(formatMs(12345), "12.3 s");
});
