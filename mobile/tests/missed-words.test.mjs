// Unit tests for lib/missed-words.ts (the missed-word safety net).
// Run: npm test   (node --test with type stripping, no extra packages)
import { test } from "node:test";
import assert from "node:assert/strict";
import { noteSend, takeMissed, shouldResend } from "../lib/missed-words.ts";

const base = {
  want: "CAT",
  showing: "",
  missed: false,
  afterAnswer: false,
  afterSync: false,
  answeredCorrectly: false,
};

test("a word sent while away is remembered once; a word sent while present isn't", () => {
  const m = new Map();
  noteSend(m, "d1", "CAT", true);
  noteSend(m, "d2", "CAT", false);
  assert.equal(takeMissed(m, "d1"), true);
  assert.equal(takeMissed(m, "d1"), false); // used once
  assert.equal(takeMissed(m, "d2"), false);
});

test("the latest send decides; a clear forgets", () => {
  const m = new Map();
  noteSend(m, "d1", "CAT", true);
  noteSend(m, "d1", "DOG", false); // it was back when the next word went
  assert.equal(takeMissed(m, "d1"), false);
  noteSend(m, "d1", "DOG", true);
  noteSend(m, "d1", "", true); // cleared while away: nothing to show later
  assert.equal(takeMissed(m, "d1"), false);
});

test("missed during a sync window → re-sent after the sync", () => {
  assert.equal(shouldResend({ ...base, missed: true, afterSync: true }), true);
});

test("missed during an answer upload → re-sent after the upload", () => {
  assert.equal(shouldResend({ ...base, missed: true, afterAnswer: true }), true);
});

test("dropped after a correct answer → NEVER raised again (any kind of rejoin)", () => {
  for (const extra of [{}, { missed: true }, { afterAnswer: true }, { afterSync: true }, { missed: true, afterSync: true }]) {
    assert.equal(shouldResend({ ...base, ...extra, answeredCorrectly: true }), false, JSON.stringify(extra));
  }
});

test("after an answer or a sync, nothing missed → not re-sent", () => {
  assert.equal(shouldResend({ ...base, afterAnswer: true }), false);
  assert.equal(shouldResend({ ...base, afterSync: true }), false);
});

test("plain rejoin (power cut, Wi-Fi back) → re-sent, as before", () => {
  assert.equal(shouldResend(base), true);
});

test("nothing wanted (Clear, Pause, break, 60 s limit) or already showing → not re-sent", () => {
  assert.equal(shouldResend({ ...base, want: "", missed: true }), false);
  assert.equal(shouldResend({ ...base, showing: "cat", missed: true }), false);
});
