// Unit tests for lib/timing-arrival.ts ("Timing data still arriving" note).
import { test } from "node:test";
import assert from "node:assert/strict";
import { timingArrival, stillArriving, justFinished, JUST_FINISHED_MS, ARRIVAL_WINDOW_MS } from "../lib/timing-arrival.ts";

const NOW = Date.parse("2026-12-13T10:00:00Z");
const ago = (ms) => new Date(NOW - ms).toISOString();
const fin = (ms) => ({ status: "finished", finished_at: ago(ms) });
const full = { press_at: "x", release_at: "x", device_result_at: "x" };
const noT11 = { press_at: "x", release_at: "x", device_result_at: null };
const noT1 = { press_at: null, release_at: "x", device_result_at: "x" };

test("finished under 2 minutes ago: shown even when every answer is in", () => {
  const a = timingArrival([fin(60_000)], [full, full], NOW);
  assert.deepEqual([a.show, a.arrived, a.total], [true, 2, 2]);
  assert.equal(a.text, "Timing data still arriving (2 of 2 answers) — refresh in a moment");
});

test("older than 2 minutes, all in: not shown", () => {
  assert.equal(timingArrival([fin(JUST_FINISHED_MS + 1000)], [full, full], NOW).show, false);
});

test("some answers missing T1 / T4 / T11: shown with X of Y, until they arrive", () => {
  const a = timingArrival([fin(5 * 60_000)], [full, noT11, noT1], NOW);
  assert.deepEqual([a.show, a.arrived, a.total], [true, 1, 3]);
  assert.match(a.text, /\(1 of 3 answers\)/);
  // they arrived → gone
  assert.equal(timingArrival([fin(5 * 60_000)], [full, full, full], NOW).show, false);
});

test("a running session with missing device times: shown", () => {
  assert.equal(timingArrival([{ status: "in_progress", finished_at: null }], [noT11], NOW).show, true);
  assert.equal(timingArrival([{ status: "paused", finished_at: null }], [full], NOW).show, false);
});

test("after 30 minutes a missing time is given up on: no note forever", () => {
  const old = fin(ARRIVAL_WINDOW_MS + 1000);
  assert.equal(stillArriving(old, NOW), false);
  assert.equal(timingArrival([old], [noT11], NOW).show, false);
  // a pending session (never started) never gets timing
  assert.equal(stillArriving({ status: "pending", finished_at: null }, NOW), false);
});

test("no timed answers (e.g. v7.9 devices): only the 2-minute note, without numbers", () => {
  const a = timingArrival([fin(30_000)], [], NOW);
  assert.equal(a.show, true);
  assert.equal(a.text, "Timing data still arriving — refresh in a moment");
  assert.equal(timingArrival([fin(10 * 60_000)], [], NOW).show, false);
});

test("nothing in scope, or bad dates: not shown", () => {
  assert.equal(timingArrival([], [noT11], NOW).show, false);
  assert.equal(justFinished({ status: "finished", finished_at: "junk" }, NOW), false);
  assert.equal(stillArriving({ status: "finished", finished_at: null }, NOW), false);
});
