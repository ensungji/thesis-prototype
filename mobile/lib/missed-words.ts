// mobile/lib/missed-words.ts
// The missed-word safety net (Phase 3a). Pure logic: unit-tested in
// tests/missed-words.test.mjs.
//
// A device is AWAY while it's offline or has said busy ("sync": a telemetry
// window, "answer": an answer upload): its Realtime connection is closed, so a
// word sent then never arrives. Each word or part sent records, per device,
// whether the device was away; a clear forgets it.
//
// When the device comes back, the current word is re-sent only if:
//   - the app still wants a word shown (nothing after Clear, Pause, a break
//     or the 60 s safety limit), and
//   - the device isn't already showing it, and
//   - the learner hasn't answered it correctly (the device drops its dots on
//     purpose after a correct answer: never raise them again), and
//   - it was missed while away, OR this is a plain rejoin (e.g. back from a
//     power cut or Wi-Fi loss: the existing behaviour). A rejoin right after
//     an answer upload or a telemetry window re-sends only a missed word.

export type MissedMap = Map<string, boolean>;

/** A word part (or a clear: chunk "") was just sent to this device. */
export function noteSend(missed: MissedMap, deviceId: string, chunk: string, away: boolean) {
  if (!chunk) missed.delete(deviceId);
  else missed.set(deviceId, away);
}

/** Read and forget: a rejoin uses the record once. */
export function takeMissed(missed: MissedMap, deviceId: string): boolean {
  const was = missed.get(deviceId) ?? false;
  missed.delete(deviceId);
  return was;
}

export type RejoinInput = {
  /** What the device should show now ("" = nothing). */
  want: string;
  /** What it says it shows. */
  showing: string;
  /** A word was sent while it was away. */
  missed: boolean;
  /** Rejoin right after an answer upload. */
  afterAnswer: boolean;
  /** Rejoin right after a telemetry window (busy "sync"). */
  afterSync: boolean;
  /** The learner already answered the current word correctly. */
  answeredCorrectly: boolean;
};

export function shouldResend(i: RejoinInput): boolean {
  if (!i.want) return false;
  if (i.showing.toUpperCase() === i.want.toUpperCase()) return false;
  if (i.answeredCorrectly) return false;
  if (i.missed) return true;
  return !i.afterAnswer && !i.afterSync;
}
