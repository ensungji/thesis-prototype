// mobile/lib/phone-clock.ts
// The phone's clock offset against the server (docs/answer-timing-plan.md,
// "Clock offset"). Pure logic with the calls passed in: unit-tested in
// tests/phone-clock.test.mjs. The session screen runs it through
// lib/use-phone-clock-sync.ts.
//
// One sample: phone t0 → server_time() gives t1, t2 → phone t3 (epoch ms).
//   offset = ((t1 − t0) + (t2 − t3)) / 2   (server − phone)
//   rtt    = (t3 − t0) − (t2 − t1)
// Each sample is stored with record_phone_clock_sync; the lowest round trip
// is kept here for the live timer (it converts the device's press_at, which
// is on server time after NTP, into phone time).

export const CLOCK_SAMPLES = 3;
export const CLOCK_SYNC_EVERY_MS = 30 * 60 * 1000;

export type ClockSample = { t0: number; t1: number; t2: number; t3: number };
export type ClockResult = { offsetMs: number; rttMs: number };

export function sampleOffset(s: ClockSample): ClockResult {
  return {
    offsetMs: (s.t1 - s.t0 + (s.t2 - s.t3)) / 2,
    rttMs: s.t3 - s.t0 - (s.t2 - s.t1),
  };
}

/** The sample with the lowest round trip (the most accurate offset). */
export function bestSample(samples: ClockSample[]): ClockResult | null {
  let best: ClockResult | null = null;
  for (const s of samples) {
    const r = sampleOffset(s);
    if (!best || r.rttMs < best.rttMs) best = r;
  }
  return best;
}

export type ClockDeps = {
  /** server_time(): { t1, t2 } epoch ms, or null when the call failed. */
  serverTime: () => Promise<{ t1: number; t2: number } | null>;
  /** record_phone_clock_sync(t0, t1, t2, t3, session). Failures are ignored. */
  record: (s: ClockSample) => Promise<unknown>;
  now?: () => number;
  samples?: number;
};

let current: ClockResult | null = null;

/** server − phone (ms) from the last sync, or null before the first one. */
export function phoneOffsetMs(): number | null {
  return current ? current.offsetMs : null;
}

/** Takes up to 3 samples, stores each, keeps the best. Never throws. */
export async function syncPhoneClock(deps: ClockDeps): Promise<ClockResult | null> {
  const now = deps.now ?? Date.now;
  const got: ClockSample[] = [];
  for (let i = 0; i < (deps.samples ?? CLOCK_SAMPLES); i++) {
    try {
      const t0 = now();
      const server = await deps.serverTime();
      const t3 = now();
      if (!server || !Number.isFinite(server.t1) || !Number.isFinite(server.t2)) continue;
      const s = { t0, t1: server.t1, t2: server.t2, t3 };
      got.push(s);
      await deps.record(s).catch(() => {});
    } catch {
      // a failed sample is skipped
    }
  }
  const best = bestSample(got);
  if (best) current = best;
  return best;
}

/** For tests. */
export function resetPhoneClock() {
  current = null;
}
