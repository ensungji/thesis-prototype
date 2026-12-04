// Unit tests for lib/clear-retry.ts (re-sending a clear that failed offline).
// Run: npm test   (node --test with type stripping, no extra packages)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  newClearRetryState,
  beginClear,
  noteClearResult,
  noteWordSent,
  resendFailedClear,
  shouldRetrySoon,
  MAX_QUICK_TRIES,
} from "../lib/clear-retry.ts";

// Stand-in for clearDevices(): records each send, succeeds or fails
function fakeClear(s, results) {
  const sent = [];
  const send = async () => {
    const seq = beginClear(s);
    const ok = results.length ? results.shift() : true;
    sent.push(ok);
    noteClearResult(s, ok, seq);
  };
  return { sent, send };
}

function failedClear(s) {
  const seq = beginClear(s);
  noteClearResult(s, false, seq);
}

test("(a) failed clear + reconnect during a running session: re-sent once", async () => {
  const s = newClearRetryState();
  failedClear(s); // Clear Display pressed while offline
  assert.equal(s.failed, true);

  const { sent, send } = fakeClear(s, [true]);
  assert.equal(await resendFailedClear(s, true, send), true);
  assert.deepEqual(sent, [true]);
  assert.equal(s.failed, false);

  // More "online" events afterwards send nothing
  assert.equal(await resendFailedClear(s, true, send), false);
  assert.equal(await resendFailedClear(s, true, send), false);
  assert.equal(sent.length, 1);
});

test("(b) failed clear, then a word sent, then reconnect: no clear sent", async () => {
  const s = newClearRetryState();
  failedClear(s);
  noteWordSent(s); // a new word reached the server
  assert.equal(s.failed, false);

  const { sent, send } = fakeClear(s, []);
  assert.equal(await resendFailedClear(s, true, send), false);
  assert.equal(sent.length, 0);
  assert.equal(shouldRetrySoon(s, true), false);
});

test("(c) clear succeeded: nothing re-sent on reconnect", async () => {
  const s = newClearRetryState();
  const seq = beginClear(s);
  noteClearResult(s, true, seq);

  const { sent, send } = fakeClear(s, []);
  assert.equal(await resendFailedClear(s, true, send), false);
  assert.equal(sent.length, 0);
});

test("still offline: nothing sent, flag kept for the real reconnect", async () => {
  const s = newClearRetryState();
  failedClear(s);
  const { sent, send } = fakeClear(s, [true]);
  assert.equal(await resendFailedClear(s, false, send), false);
  assert.equal(sent.length, 0);
  assert.equal(s.failed, true);
  assert.equal(await resendFailedClear(s, true, send), true);
  assert.equal(sent.length, 1);
});

test("re-send fails again: flag stays, next reconnect tries again", async () => {
  const s = newClearRetryState();
  failedClear(s);
  const { sent, send } = fakeClear(s, [false, true]);
  assert.equal(await resendFailedClear(s, true, send), true);
  assert.equal(s.failed, true);
  assert.equal(await resendFailedClear(s, true, send), true);
  assert.equal(s.failed, false);
  assert.deepEqual(sent, [false, true]);
});

test("a word sent while a clear is still running wins over that clear's failure", () => {
  const s = newClearRetryState();
  const seq = beginClear(s); // clear request goes out (slow, offline)
  noteWordSent(s); // meanwhile a word reaches the server
  noteClearResult(s, false, seq); // the old clear finally fails
  assert.equal(s.failed, false);
});

test("two reconnect events at once: only one re-send", async () => {
  const s = newClearRetryState();
  failedClear(s);
  let calls = 0;
  let release;
  const send = () =>
    new Promise((r) => {
      calls++;
      release = () => {
        noteClearResult(s, true, s.wordSeq);
        r();
      };
    });
  const first = resendFailedClear(s, true, send);
  assert.equal(await resendFailedClear(s, true, send), false);
  release();
  assert.equal(await first, true);
  assert.equal(calls, 1);
});

test("quick retries: only while still looking online, at most MAX_QUICK_TRIES", () => {
  const s = newClearRetryState();
  failedClear(s);
  assert.equal(shouldRetrySoon(s, false), false); // offline: wait for reconnect
  for (let i = 0; i < MAX_QUICK_TRIES; i++) {
    assert.equal(shouldRetrySoon(s, true), true);
    s.quickTries += 1;
  }
  assert.equal(shouldRetrySoon(s, true), false);
  const seq = beginClear(s);
  noteClearResult(s, true, seq);
  assert.equal(s.quickTries, 0);
});
