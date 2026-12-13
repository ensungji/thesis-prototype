// Unit tests for lib/latency-plan.ts (Latency Test Mode rules and schedule).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  clipWord, clipFileName, parseClipName, clipIdOk, wordFromFileName, clampTrials,
  buildSchedule, isSyncPoint, cooldownLeftMs, groupRuns, runFilter, warmupPressId, isWarmupPressId,
  MAX_TRIALS, DEFAULT_TRIALS, COOLDOWN_MS,
} from "../lib/latency-plan.ts";

test("clip names: letters only, round trip, clip id fits the firmware rule", () => {
  assert.equal(clipWord(" cat! "), "CAT");
  assert.equal(clipWord("123"), null);
  assert.equal(clipWord("a".repeat(31)), null);
  const name = clipFileName("Apple", "0a1b2c3d");
  assert.equal(name, "apple_0a1b2c3d.wav");
  assert.deepEqual(parseClipName(name), { name, clipId: "apple_0a1b2c3d", word: "APPLE" });
  assert.equal(clipIdOk(parseClipName(clipFileName("a".repeat(30), "ffffffff")).clipId), true); // 39 chars
  assert.equal(parseClipName("notes.txt"), null);
  assert.equal(parseClipName("CAT_0a1b2c3d.wav"), null); // only names the app made
  assert.throws(() => clipFileName("cat", "xyz"));
  assert.equal(clipIdOk("bad id"), false);
});

test("word guessed from the uploaded file's name", () => {
  assert.equal(wordFromFileName("cat.wav"), "CAT");
  assert.equal(wordFromFileName("Book-take2.WAV"), "BOOK");
  assert.equal(wordFromFileName("123.wav"), "");
});

test("trials: default 30, capped at 50, at least 1", () => {
  assert.equal(clampTrials(NaN), DEFAULT_TRIALS);
  assert.equal(clampTrials(80), MAX_TRIALS);
  assert.equal(clampTrials(0), 1);
});

test("one device: N steps, words take turns", () => {
  const s = buildSchedule("dots", ["A"], 4, 3);
  assert.deepEqual(s.map((x) => [x.trialNo, x.deviceIds.join(), x.itemIndex]), [[1, "A", 0], [2, "A", 1], [3, "A", 2], [4, "A", 0]]);
});

test("two devices, dots: parallel (both in each step)", () => {
  const s = buildSchedule("dots", ["A", "B"], 3, 1, "alternating");
  assert.equal(s.length, 3);
  assert.deepEqual(s[0].deviceIds, ["A", "B"]);
});

test("two devices, answer, alternating: A, B, A, B; N per device; same word per round", () => {
  const s = buildSchedule("answer", ["A", "B"], 3, 2);
  assert.deepEqual(s.map((x) => [x.trialNo, x.deviceIds.join(), x.itemIndex]),
    [[1, "A", 0], [1, "B", 0], [2, "A", 1], [2, "B", 1], [3, "A", 0], [3, "B", 0]]);
  assert.equal(buildSchedule("full", ["A", "B"], 80, 1).length, 100); // 50 per device
});

test("two devices, answer, simultaneous: one step = both", () => {
  const s = buildSchedule("answer", ["A", "B"], 2, 1, "simultaneous");
  assert.deepEqual(s.map((x) => x.deviceIds.join()), ["A,B", "A,B"]);
});

test("checkpoint every 10 trials, after the round is complete, never after the last", () => {
  const one = buildSchedule("dots", ["A"], 30, 1);
  assert.deepEqual(one.map((_, i) => i).filter((i) => isSyncPoint(one, i)), [9, 19]);
  const alt = buildSchedule("answer", ["A", "B"], 20, 1);
  assert.deepEqual(alt.map((_, i) => i).filter((i) => isSyncPoint(alt, i)), [19]); // after B's trial 10
});

test("cooldown: 2 min from the device's last run end; an open run counts as now", () => {
  const now = Date.parse("2026-12-13T10:00:00Z");
  const runs = [
    { session_id: "s1", device_id: "A", ended_at: "2026-12-13T09:59:00Z", started_at: "2026-12-13T09:55:00Z" },
    { session_id: "s0", device_id: "A", ended_at: "2026-12-13T09:00:00Z", started_at: "2026-12-13T08:55:00Z" },
    { session_id: "s2", device_id: "B", ended_at: null, started_at: "2026-12-13T09:58:00Z" },
  ];
  assert.equal(cooldownLeftMs(runs, "A", now), 60000);
  assert.equal(cooldownLeftMs(runs, "B", now), COOLDOWN_MS);
  assert.equal(cooldownLeftMs(runs, "C", now), 0);
});

test("a two-device run's sessions group into one run; its filter is the run's window", () => {
  const r = (id, dev, at, end, by = "adm", type = "answer") =>
    ({ session_id: id, device_id: dev, device_code: dev === "A" ? "DOTS-0001" : "DOTS-0002", test_type: type, started_by: by, started_at: at, ended_at: end });
  const runs = [
    r("s1", "A", "2026-12-13T10:00:00Z", "2026-12-13T10:10:00Z"),
    r("s2", "B", "2026-12-13T10:00:03Z", "2026-12-13T10:10:02Z"),
    r("s3", "A", "2026-12-13T11:00:00Z", "2026-12-13T11:05:00Z"),
  ];
  const g = groupRuns(runs);
  assert.equal(g.length, 2);
  assert.deepEqual(g[0].sessions.map((s) => s.session_id), ["s3"]);
  assert.deepEqual(runFilter(g[0]), { session_id: "s3" });
  assert.deepEqual(g[1].deviceCodes, ["DOTS-0001", "DOTS-0002"]);
  assert.deepEqual(runFilter(g[1]), { is_test: true, from: "2026-12-13T10:00:00Z", to: "2026-12-13T10:10:03.000Z" });
  // a different test type or a long gap is a different run
  assert.equal(groupRuns([r("x", "A", "2026-12-13T10:00:00Z", null), r("y", "B", "2026-12-13T10:00:01Z", null, "adm", "dots")]).length, 2);
});

test("warm-up press id: 36 characters, not a uuid (no timing row is ever stored)", () => {
  const id = warmupPressId("0123456789abcdef0123456789ab");
  assert.equal(id.length, 36);
  assert.equal(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id), false);
  assert.equal(isWarmupPressId(id), true);
  assert.equal(warmupPressId("").length, 36);
  assert.equal(isWarmupPressId("0a1b2c3d-0000-4000-8000-000000000000"), false);
});
