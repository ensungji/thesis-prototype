// Unit tests for lib/phone-clock.ts (the phone's offset against the server).
// Run: npm test   (node --test with type stripping, no extra packages)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  sampleOffset,
  bestSample,
  syncPhoneClock,
  phoneOffsetMs,
  resetPhoneClock,
  CLOCK_SAMPLES,
} from "../lib/phone-clock.ts";

test("offset and round trip from four timestamps", () => {
  // Server is 500 ms ahead; 100 ms each way; server takes 2 ms
  const s = { t0: 1000, t1: 1600, t2: 1602, t3: 1202 };
  assert.deepEqual(sampleOffset(s), { offsetMs: 500, rttMs: 200 });
});

test("the lowest round trip wins", () => {
  const r = bestSample([
    { t0: 0, t1: 900, t2: 900, t3: 800 }, // rtt 800
    { t0: 0, t1: 540, t2: 540, t3: 80 }, // rtt 80, offset 500
    { t0: 0, t1: 700, t2: 700, t3: 400 }, // rtt 400
  ]);
  assert.deepEqual(r, { offsetMs: 500, rttMs: 80 });
  assert.equal(bestSample([]), null);
});

test("sync: 3 samples, each stored, the best kept for the timer", async () => {
  resetPhoneClock();
  let clock = 10_000;
  const rtts = [300, 60, 120];
  let i = 0;
  const recorded = [];
  const res = await syncPhoneClock({
    now: () => clock,
    serverTime: async () => {
      const rtt = rtts[i++];
      clock += rtt / 2;
      const t1 = clock + 2000; // server 2 s ahead
      clock += rtt / 2;
      return { t1, t2: t1 };
    },
    record: async (s) => recorded.push(s),
  });
  assert.equal(recorded.length, CLOCK_SAMPLES);
  assert.deepEqual(res, { offsetMs: 2000, rttMs: 60 });
  assert.equal(phoneOffsetMs(), 2000);
});

test("failed samples are skipped; all failed keeps the previous offset", async () => {
  resetPhoneClock();
  assert.equal(phoneOffsetMs(), null);
  let n = 0;
  const ok = await syncPhoneClock({
    now: () => 0,
    serverTime: async () => (n++ === 1 ? { t1: 40, t2: 40 } : null),
    record: async () => {
      throw new Error("offline");
    },
  });
  assert.deepEqual(ok, { offsetMs: 40, rttMs: 0 });
  const none = await syncPhoneClock({
    now: () => 0,
    serverTime: async () => {
      throw new Error("offline");
    },
    record: async () => {},
  });
  assert.equal(none, null);
  assert.equal(phoneOffsetMs(), 40);
});
