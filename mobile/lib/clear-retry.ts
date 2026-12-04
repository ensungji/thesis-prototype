// mobile/lib/clear-retry.ts
// When a "clear the display" command fails to reach the server (phone
// offline), we send it again once the phone is back online.
//
// Rules:
//   - A late clear is safe. A late WORD is not, so words are never queued
//     or re-sent automatically. Only clears are retried.
//   - A word that reaches the server after a failed clear cancels that clear,
//     so a late clear can never wipe a word that was sent after it.
//   - Only one re-send runs at a time.
//
// No React Native imports, so it runs under plain `node --test`.

export type ClearRetryState = {
  /** The last clear didn't reach the server and no word has replaced it. */
  failed: boolean;
  /** A re-send is running right now. */
  resending: boolean;
  /** Goes up every time a word reaches the server. */
  wordSeq: number;
  /** Re-sends tried while the phone still looked online (see shouldRetrySoon). */
  quickTries: number;
};

/** Quick re-sends while the phone hasn't noticed it's offline yet. */
export const MAX_QUICK_TRIES = 3;

export function newClearRetryState(): ClearRetryState {
  return { failed: false, resending: false, wordSeq: 0, quickTries: 0 };
}

/** Call when a clear starts. Pass the result to noteClearResult. */
export function beginClear(s: ClearRetryState): number {
  return s.wordSeq;
}

/**
 * Call when a clear insert has finished. `seq` is what beginClear returned.
 * If a word reached the server while this clear was running, a failure is
 * ignored: the word is newer and must stay up.
 */
export function noteClearResult(s: ClearRetryState, ok: boolean, seq: number) {
  if (ok) {
    s.failed = false;
    s.quickTries = 0;
  } else if (s.wordSeq === seq) {
    s.failed = true;
  }
}

/** Call when a word insert reached the server. Cancels any failed clear. */
export function noteWordSent(s: ClearRetryState) {
  s.wordSeq += 1;
  s.failed = false;
  s.quickTries = 0;
}

/**
 * Re-send the failed clear if there is one and the phone is online.
 * Reads the state at the moment it runs (not a captured value).
 * Returns true if a re-send was started.
 */
export async function resendFailedClear(
  s: ClearRetryState,
  online: boolean,
  send: () => Promise<void>
): Promise<boolean> {
  if (!online || !s.failed || s.resending) return false;
  s.resending = true;
  try {
    await send();
  } finally {
    s.resending = false;
  }
  return true;
}

/**
 * The network check needs a few failed pings (up to ~15 s) before it says
 * "offline". If Wi-Fi comes back inside that gap there is never a
 * "back online" event, so while the phone still looks online we also try
 * again a few times on a short timer.
 */
export function shouldRetrySoon(s: ClearRetryState, online: boolean): boolean {
  return online && s.failed && s.quickTries < MAX_QUICK_TRIES;
}
