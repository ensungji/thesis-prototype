// Unit tests for lib/timing-seen.ts (mark_timing_seen retried every 2 s, up to 60 s).
// Run: npm test   (node --test with type stripping, no extra packages)
import { test } from "node:test";
import assert from "node:assert/strict";
import { markTimingSeen, SEEN_RETRY_MS, SEEN_MAX_MS } from "../lib/timing-seen.ts";

// A fake clock: timers run when the test advances time
function fakeTime() {
  let now = 1_000_000;
  let timers = [];
  return {
    now: () => now,
    setTimer: (fn, ms) => {
      const h = { at: now + ms, fn };
      timers.push(h);
      return h;
    },
    clearTimer: (h) => {
      timers = timers.filter((t) => t !== h);
    },
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        await flush(); // let a call in flight finish and schedule its retry
        timers.sort((a, b) => a.at - b.at);
        const next = timers[0];
        if (!next || next.at > end) break;
        timers.shift();
        now = next.at;
        next.fn();
        await flush();
      }
      now = end;
    },
    pending: () => timers.length,
  };
}
const flush = () => new Promise((r) => setImmediate(r));

function rpcReturning(results) {
  const calls = [];
  const rpc = async (pressId, kind, seenAtIso) => {
    calls.push({ pressId, kind, seenAtIso });
    const r = results.length ? results.shift() : { data: false, error: null };
    if (r instanceof Error) throw r;
    return r;
  };
  return { rpc, calls };
}

const SEEN_AT = Date.UTC(2026, 11, 13, 9, 0, 0, 123);

test("saved at once when the row already exists", async () => {
  const time = fakeTime();
  const { rpc, calls } = rpcReturning([{ data: true, error: null }]);
  const h = markTimingSeen("p1", "press", SEEN_AT, { rpc, isOnline: () => true, ...time });
  assert.equal(await h.done, "saved");
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { pressId: "p1", kind: "press", seenAtIso: "2026-12-13T09:00:00.123Z" });
});

test("false until the row appears: retried every 2 s with the SAME seen_at", async () => {
  const time = fakeTime();
  const { rpc, calls } = rpcReturning([
    { data: false, error: null },
    { data: false, error: null },
    { data: false, error: null },
    { data: true, error: null },
  ]);
  const h = markTimingSeen("p1", "result", SEEN_AT, { rpc, isOnline: () => true, ...time });
  await flush();
  assert.equal(calls.length, 1);
  await time.advance(SEEN_RETRY_MS - 1);
  assert.equal(calls.length, 1); // not before 2 s
  await time.advance(1);
  assert.equal(calls.length, 2);
  await time.advance(2 * SEEN_RETRY_MS);
  assert.equal(await h.done, "saved");
  assert.equal(calls.length, 4);
  assert.ok(calls.every((c) => c.seenAtIso === calls[0].seenAtIso && c.kind === "result"));
});

test("gives up after 60 s (31 calls at most)", async () => {
  const time = fakeTime();
  const { rpc, calls } = rpcReturning([]);
  const h = markTimingSeen("p1", "press", SEEN_AT, { rpc, isOnline: () => true, ...time });
  await time.advance(SEEN_MAX_MS + 10 * SEEN_RETRY_MS);
  assert.equal(await h.done, "gave_up");
  assert.ok(calls.length <= SEEN_MAX_MS / SEEN_RETRY_MS + 1, `calls: ${calls.length}`);
  assert.ok(calls.length >= SEEN_MAX_MS / SEEN_RETRY_MS, `calls: ${calls.length}`);
  assert.equal(time.pending(), 0);
});

test("a server refusal (e.g. Not your session) stops at once", async () => {
  const time = fakeTime();
  const { rpc, calls } = rpcReturning([{ data: null, error: { message: "Not your session", code: "42501" } }]);
  const h = markTimingSeen("p1", "press", SEEN_AT, { rpc, isOnline: () => true, ...time });
  assert.equal(await h.done, "refused");
  await time.advance(10 * SEEN_RETRY_MS);
  assert.equal(calls.length, 1);
});

test("a network failure is retried inside the window", async () => {
  const time = fakeTime();
  const { rpc, calls } = rpcReturning([
    { data: null, error: { message: "Network request failed" } },
    new Error("socket hang up"),
    { data: true, error: null },
  ]);
  const h = markTimingSeen("p1", "press", SEEN_AT, { rpc, isOnline: () => true, ...time });
  await time.advance(3 * SEEN_RETRY_MS);
  assert.equal(await h.done, "saved");
  assert.equal(calls.length, 3);
});

test("offline: skipped, never queued; going offline stops the retries", async () => {
  const time = fakeTime();
  const a = rpcReturning([]);
  const h1 = markTimingSeen("p1", "press", SEEN_AT, { rpc: a.rpc, isOnline: () => false, ...time });
  assert.equal(await h1.done, "offline");
  assert.equal(a.calls.length, 0);

  let online = true;
  const b = rpcReturning([]);
  const h2 = markTimingSeen("p2", "press", SEEN_AT, { rpc: b.rpc, isOnline: () => online, ...time });
  await flush();
  online = false;
  await time.advance(SEEN_RETRY_MS);
  assert.equal(await h2.done, "offline");
  assert.equal(b.calls.length, 1);
  assert.equal(time.pending(), 0);
});

test("cancel (screen closed) stops the retries", async () => {
  const time = fakeTime();
  const { rpc, calls } = rpcReturning([]);
  const h = markTimingSeen("p1", "press", SEEN_AT, { rpc, isOnline: () => true, ...time });
  await flush();
  h.cancel();
  assert.equal(await h.done, "cancelled");
  await time.advance(10 * SEEN_RETRY_MS);
  assert.equal(calls.length, 1);
  assert.equal(time.pending(), 0);
});
