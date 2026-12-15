// Unit tests for lib/answer-timer.ts (the live answer timer).
// Run: npm test   (node --test with type stripping, no extra packages)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  NO_RESULT_MS,
  MAX_PRESS_LAG_MS,
  pressStart,
  startTimer,
  finishTimer,
  timerState,
  timerLabel,
  timerLines,
  formatSeconds,
  attemptEndsTimer,
  resultFromAttempt,
  resultFromTiming,
} from "../lib/answer-timer.ts";

const T = 1_765_000_000_000; // some phone time (ms)

test("counts from press_at converted to phone time with the offset", () => {
  // Device (≈ server) is 2 s ahead of the phone: offset = server − phone = +2000
  const r = pressStart(T + 2000 - 600, T, 2000); // pressed 600 ms before it arrived
  assert.deepEqual(r, { startAt: T - 600, fromPressAt: true });
});

test("no offset measured yet: press_at is used as is", () => {
  assert.deepEqual(pressStart(T - 400, T, null), { startAt: T - 400, fromPressAt: true });
});

test("negative (press 'after' it arrived) → counts from when the app received it", () => {
  assert.deepEqual(pressStart(T + 300, T, 0), { startAt: T, fromPressAt: false });
});

test("absurd (older than 15 s) → counts from when the app received it", () => {
  assert.deepEqual(pressStart(T - MAX_PRESS_LAG_MS - 1, T, 0), { startAt: T, fromPressAt: false });
  assert.deepEqual(pressStart(T - MAX_PRESS_LAG_MS, T, 0), { startAt: T - MAX_PRESS_LAG_MS, fromPressAt: true });
});

test("no press_at (device without a clock) or junk → counts from receipt", () => {
  for (const v of [undefined, null, 0, -5, NaN, Infinity]) {
    assert.deepEqual(pressStart(v, T, 0), { startAt: T, fromPressAt: false });
  }
});

test("running → result: the time stops at the result", () => {
  let t = startTimer({ pressId: "p1", studentId: "s1", pressAt: T - 500, receivedAt: T, phoneOffsetMs: 0 });
  assert.equal(timerLabel(timerState(t, T + 1900)), "Answering 2.4 s");
  t = finishTimer(t, "correct", T + 4300);
  assert.equal(timerLabel(timerState(t, T + 9999)), "Correct · 4.8 s");
  assert.deepEqual(timerLines(timerState(t, T + 9999)), { status: "Correct", time: "4.8 s", spoken: "Correct · 4.8 s" });
});

test("only the first result counts", () => {
  let t = startTimer({ pressId: "p1", studentId: "s1", receivedAt: T, phoneOffsetMs: null });
  t = finishTimer(t, "wrong", T + 3000);
  t = finishTimer(t, "correct", T + 5000);
  assert.equal(timerLabel(timerState(t, T + 6000)), "Wrong · 3.0 s");
});

test("no result in 40 s → 'No result'; a late result still replaces it", () => {
  let t = startTimer({ pressId: "p1", studentId: "s1", receivedAt: T, phoneOffsetMs: null });
  assert.equal(timerState(t, T + NO_RESULT_MS - 1).kind, "running");
  assert.equal(timerLabel(timerState(t, T + NO_RESULT_MS)), "No result");
  t = finishTimer(t, "review", T + 45000);
  assert.equal(timerLabel(timerState(t, T + 46000)), "Review · 45.0 s");
});

test("labels for every result, and never a negative time", () => {
  const t = startTimer({ pressId: "p", studentId: "s", receivedAt: T, phoneOffsetMs: null });
  assert.equal(timerLabel(timerState(finishTimer(t, "not_graded", T + 1234), 0)), "Not graded · 1.2 s");
  assert.equal(timerLabel(timerState(t, T - 50)), "Answering 0.0 s");
  assert.equal(formatSeconds(-3), "0.0 s");
});

test("a voice grade for the same learner and word ends the timer", () => {
  const t = startTimer({ pressId: "p", studentId: "s1", sessionWordId: "w1", receivedAt: T, phoneOffsetMs: null });
  assert.equal(attemptEndsTimer(t, { student_id: "s1", session_word_id: "w1", graded_by: "auto" }), true);
  assert.equal(attemptEndsTimer(t, { student_id: "s1", session_word_id: null, graded_by: "auto" }), true);
});

test("hand grades, Missed, Skipped, other learners and other words don't", () => {
  const t = startTimer({ pressId: "p", studentId: "s1", sessionWordId: "w1", receivedAt: T, phoneOffsetMs: null });
  for (const g of ["teacher", "missed", "skipped", null, undefined]) {
    assert.equal(attemptEndsTimer(t, { student_id: "s1", session_word_id: "w1", graded_by: g }), false);
  }
  assert.equal(attemptEndsTimer(t, { student_id: "s2", session_word_id: "w1", graded_by: "auto" }), false);
  assert.equal(attemptEndsTimer(t, { student_id: "s1", session_word_id: "w2", graded_by: "auto" }), false);
  // a stopped timer isn't stopped again
  assert.equal(attemptEndsTimer(finishTimer(t, "correct", T), { student_id: "s1", graded_by: "auto" }), false);
});

test("results from a word_attempts row and from answer_timings.result", () => {
  assert.equal(resultFromAttempt({ student_id: "s", is_correct: true, needs_review: false }), "correct");
  assert.equal(resultFromAttempt({ student_id: "s", is_correct: false }), "wrong");
  assert.equal(resultFromAttempt({ student_id: "s", is_correct: true, needs_review: true }), "review");
  assert.equal(resultFromTiming("correct"), "correct");
  assert.equal(resultFromTiming("review"), "review");
  assert.equal(resultFromTiming("no_word"), "not_graded");
  assert.equal(resultFromTiming("error"), "not_graded");
  assert.equal(resultFromTiming(null), null); // the press row, no result yet
});
