// Unit tests for lib/latency-runner.ts on a fake clock with simulated devices.
import { test } from "node:test";
import assert from "node:assert/strict";
import { runLatencyTest } from "../lib/latency-runner.ts";
import { buildSchedule, isSyncPoint, DWELL_MS, GAP_MS, warmupPressId } from "../lib/latency-plan.ts";

const TIMING = { gapMs: 2000, resultTimeoutMs: 40000, rejoinTimeoutMs: 45000, readyTimeoutMs: 30000, syncWaitMs: 45000, maxLostInARow: 3 };

// A small world: a clock, scheduled events, devices that behave like v8.0
function world({ lose = () => false, ignoreTests = false, failCreate = null } = {}) {
  let now = 1_000_000;
  let events = [];
  const at = (ms, fn) => events.push({ t: now + ms, fn });
  const devices = {};
  const sent = []; // every command row, with the time
  const ended = [];
  const seen = [];
  const results = new Map();
  const logs = [];
  let pressN = 0;
  const dev = (id) => (devices[id] ??= { online: true, busy: "", syncEndedAt: 0, answerEndedAt: 0, lastCmd: 0, queued: 0, sw: null });
  const tick = () => {
    events.sort((a, b) => a.t - b.t);
    while (events.length && events[0].t <= now) events.shift().fn();
    // idle telemetry: dots down, 8 s quiet, something queued
    for (const d of Object.values(devices)) {
      if (!d.busy && d.queued > 0 && !d.showing && now - d.lastCmd >= 8000) {
        d.busy = "sync";
        d.queued = 0;
        at(2000, () => { d.busy = ""; d.syncEndedAt = now; });
      }
    }
  };
  const deps = {
    now: () => now,
    sleep: async (ms) => {
      const end = now + ms;
      while (now < end) {
        now = Math.min(end, now + 50);
        tick();
      }
    },
    createSession: async (id) => {
      if (failCreate === id) throw new Error("create failed");
      const d = dev(id);
      d.queued += 1; // clock sync due after the pairing change
      return { sessionId: `sess-${id}`, wordIds: { CAT: `sw-${id}-CAT`, BOOK: `sw-${id}-BOOK` } };
    },
    endSession: async (s) => { ended.push(s); },
    insertCommands: async (rows) => {
      for (const r of rows) {
        sent.push({ ...r, t: now });
        const d = dev(r.device_id);
        d.lastCmd = now;
        if (r.command_type === "display_chunk") {
          d.queued += 1;
          d.showing = r.payload.chunk;
        } else if (!ignoreTests) {
          const press = r.payload.press_id;
          const warm = press.startsWith("warmup");
          const lost = !warm && lose(r.device_id, press);
          at(300, () => { d.busy = "answer"; d.showing = ""; });
          if (!lost && !warm) at(4000, () => results.set(press, { result: "correct", seenAt: now }));
          at(lost ? 41000 : 6000, () => { d.busy = ""; d.answerEndedAt = now; d.queued = 0; });
        }
      }
      return null;
    },
    signedUrl: async (name) => `https://x/storage/v1/object/sign/latency-clips/${name}?token=t`,
    newPressId: () => `00000000-0000-4000-8000-${String(++pressN).padStart(12, "0")}`,
    warmupPressId: () => warmupPressId("ab"),
    watchPress: () => {},
    resultFor: (p) => results.get(p) ?? null,
    markSeen: (p, kind, t) => seen.push([p, kind, t]),
    deviceState: (id) => devices[id] ?? null,
    syncClock: async () => {},
    log: (...a) => logs.push(a),
    onProgress: () => {},
  };
  return { deps, sent, ended, seen, logs, devices, get now() { return now; }, dev };
}

function plan(type, deviceIds, trials, items, mode) {
  const steps = buildSchedule(type, deviceIds, trials, items.length, mode);
  return {
    testType: type,
    devices: deviceIds.map((id) => ({ id, code: `DOTS-${id}` })),
    items,
    steps,
    syncAfter: steps.map((_, i) => isSyncPoint(steps, i)),
    timing: { ...TIMING, dwellMs: DWELL_MS[type] },
  };
}

const CAT = { word: "CAT", chunk: "CAT", totalChunks: 1, clipId: "cat_00000001", clipName: "cat_00000001.wav" };
const BOOK = { word: "BOOK", chunk: "BOOK", totalChunks: 1, clipId: "book_00000002", clipName: "book_00000002.wav" };

test("dots, one device: clear, word/clear per trial with the gap, a telemetry checkpoint after 10, ended", async () => {
  const w = world();
  const r = await runLatencyTest(plan("dots", ["A"], 12, [CAT]), w.deps, { aborted: false });
  assert.equal(r.status, "done", r.message);
  const words = w.sent.filter((c) => c.payload.chunk);
  const clears = w.sent.filter((c) => !c.payload.chunk);
  assert.equal(words.length, 12);
  assert.equal(clears.length, 1 + 12 + 1); // first, after each trial, last
  assert.ok(w.sent.every((c) => c.app_sent_at && c.session_id === "sess-A"));
  assert.equal(words[0].payload.session_word_id, "sw-A-CAT");
  // dwell before each clear, and at least the gap before the next word
  for (let i = 0; i < words.length; i++) {
    const clear = w.sent.find((c) => !c.payload.chunk && c.t > words[i].t);
    assert.ok(clear.t - words[i].t >= DWELL_MS.dots, "dwell");
    if (words[i + 1]) assert.ok(words[i + 1].t - clear.t >= GAP_MS, "gap");
  }
  // the device synced between trial 10's clear and trial 11's word
  assert.ok(w.devices.A.syncEndedAt > 0);
  assert.ok(words[10].t - words[9].t > 10000, "held for the checkpoint");
  assert.deepEqual(w.ended, ["sess-A"]);
});

test("answer, one device: warm-up per clip (no word up, not a uuid), then word → test answer → result → clear", async () => {
  const w = world();
  const r = await runLatencyTest(plan("answer", ["A"], 3, [CAT, BOOK]), w.deps, { aborted: false });
  assert.equal(r.status, "done", r.message);
  const tests = w.sent.filter((c) => c.command_type === "latency_test_answer");
  assert.equal(tests.length, 2 + 3);
  assert.ok(tests.slice(0, 2).every((c) => c.payload.press_id.startsWith("warmup") && !c.payload.session_word_id));
  assert.deepEqual(tests.slice(0, 2).map((c) => c.payload.clip_id), ["cat_00000001", "book_00000002"]);
  // no word was up for the warm-ups
  const firstWord = w.sent.find((c) => c.payload.chunk);
  assert.ok(firstWord.t > tests[1].t);
  // each real one: its word first (same session word), with a fresh link
  for (const c of tests.slice(2)) {
    const word = [...w.sent].reverse().find((x) => x.payload.chunk && x.t <= c.t);
    assert.equal(word.payload.session_word_id, c.payload.session_word_id);
    assert.match(c.payload.clip_url, /latency-clips/);
    assert.ok(c.app_sent_at);
  }
  assert.deepEqual(r.results.map((x) => [x.trialNo, x.word, x.result]), [[1, "CAT", "correct"], [2, "BOOK", "correct"], [3, "CAT", "correct"]]);
  assert.equal(w.seen.filter(([, k]) => k === "result").length, 3); // T10 for each, never for warm-ups
  assert.ok(w.seen.every(([p]) => !p.startsWith("warmup")));
  assert.deepEqual(w.ended, ["sess-A"]);
});

test("two devices, simultaneous: one insert for both; lost answers counted per device; 3 in a row stops the run", async () => {
  const w = world({ lose: (dev) => dev === "B" });
  const r = await runLatencyTest(plan("answer", ["A", "B"], 10, [CAT], "simultaneous"), w.deps, { aborted: false });
  assert.equal(r.status, "error");
  assert.match(r.message, /DOTS-B lost 3 answers in a row/);
  assert.deepEqual(r.lostByDevice, { "DOTS-B": 3 });
  const real = w.sent.filter((c) => c.command_type === "latency_test_answer" && !c.payload.press_id.startsWith("warmup"));
  // pairs sent at the same moment
  assert.equal(real.length, 6);
  for (let i = 0; i < real.length; i += 2) assert.equal(real[i].t, real[i + 1].t);
  assert.equal(r.results.filter((x) => x.deviceCode === "DOTS-A" && x.result === "correct").length, 3);
  assert.equal(w.logs.filter(([, e]) => e === "latency_trial_lost").length, 3);
  assert.deepEqual(w.ended.sort(), ["sess-A", "sess-B"]);
  const last = w.sent[w.sent.length - 1];
  assert.equal(last.payload.chunk, ""); // dots cleared at the end
});

test("two devices, alternating: A then B, never at the same time", async () => {
  const w = world();
  const r = await runLatencyTest(plan("full", ["A", "B"], 2, [CAT]), w.deps, { aborted: false });
  assert.equal(r.status, "done", r.message);
  const real = w.sent.filter((c) => c.command_type === "latency_test_answer" && !c.payload.press_id.startsWith("warmup"));
  assert.deepEqual(real.map((c) => c.device_id), ["A", "B", "A", "B"]);
  assert.deepEqual(r.results.map((x) => [x.trialNo, x.deviceCode]), [[1, "DOTS-A"], [1, "DOTS-B"], [2, "DOTS-A"], [2, "DOTS-B"]]);
});

test("abort: stops, clears the dots and ends every session", async () => {
  const w = world();
  const flag = { aborted: false };
  const orig = w.deps.sleep;
  w.deps.sleep = async (ms) => {
    await orig(ms);
    if (w.now > 1_000_000 + 30000) flag.aborted = true;
  };
  const r = await runLatencyTest(plan("dots", ["A", "B"], 30, [CAT]), w.deps, flag);
  assert.equal(r.status, "aborted");
  assert.deepEqual(w.ended.sort(), ["sess-A", "sess-B"]);
  const last = w.sent.slice(-2);
  assert.ok(last.every((c) => c.payload.chunk === ""));
});

test("the second session can't be created: the first one is still ended", async () => {
  const w = world({ failCreate: "B" });
  const r = await runLatencyTest(plan("dots", ["A", "B"], 5, [CAT]), w.deps, { aborted: false });
  assert.equal(r.status, "error");
  assert.deepEqual(w.ended, ["sess-A"]);
});

test("a device that ignores test answers (not v8.0) stops the run at the warm-up", async () => {
  const w = world({ ignoreTests: true });
  const r = await runLatencyTest(plan("answer", ["A"], 5, [CAT]), w.deps, { aborted: false });
  assert.equal(r.status, "error");
  assert.match(r.message, /firmware v8\.0/);
  assert.deepEqual(w.ended, ["sess-A"]);
});
