// mobile/lib/latency-runner.ts
// Latency Test Mode (admin only): runs one test, step by step.
//
//   start   create the test session(s) (TEST01), clear the dots, sync the
//           phone clock, wait for each device's clock sync (it re-syncs when
//           it's paired to TEST01), then one uncounted warm-up answer per
//           clip per device (answer / full) so the clip is in its cache
//   dots    word up (C1) → dwell → clear → gap
//   answer  word up → dwell → latency_test_answer {press_id, clip_id, fresh
//   / full  signed URL, session_word_id} → result (answer_timings) within
//           40 s → device back on Realtime → clear → gap
//   every 10 trials: dots down, wait for the device's "sync" (telemetry
//           window) and its rejoin, so its 32-item queue never overflows
//   end     ALWAYS (done, abort, error): clear the dots, end every session
//           created (end_latency_test_session gives the device back)
//
// Coil safety: dots are cleared after every trial, at least a 2 s gap, the
// caller caps trials at 50 per device and enforces a cooldown between runs.
//
// No imports: the screen passes in the plan (lib/latency-plan.ts), timings,
// and every side effect, so node --test can run it on a fake clock.

export type RunTestType = "dots" | "answer" | "full";

export type RunDevice = { id: string; code: string; sessionId: string };

export type RunItem = {
  word: string;
  chunk: string; // first part on the display (5 cells)
  totalChunks: number;
  clipId?: string; // answer / full
  clipName?: string; // file in latency-clips
};

export type DeviceState = { online: boolean; busy: string; syncEndedAt: number; answerEndedAt: number };

export type CommandRow = {
  device_id: string;
  session_id: string;
  command_type: "display_chunk" | "latency_test_answer";
  app_sent_at?: string;
  payload: Record<string, unknown>;
};

export type TrialResult = {
  step: number;
  trialNo: number;
  deviceCode: string;
  word: string;
  kind: "word" | "answer";
  result: string | null; // correct / wrong / review / error / no_word; null = lost or a word trial
  lost?: string; // why no result came
  phoneMs?: number; // answer sent → result seen, phone clock only (a quick check)
};

export type Progress = {
  phase: "starting" | "clock" | "warmup" | "trial" | "checkpoint" | "ending" | "done" | "aborted" | "error";
  step: number; // steps finished
  totalSteps: number;
  trialNo: number;
  word: string;
  deviceCodes: string[];
  note: string;
  results: TrialResult[];
  lostByDevice: Record<string, number>;
};

export type RunSummary = {
  status: "done" | "aborted" | "error";
  message: string;
  results: TrialResult[];
  lostByDevice: Record<string, number>;
  sessions: string[];
  notes: string[];
};

export type RunPlan = {
  testType: RunTestType;
  /** The devices chosen (sessions are created by deps.createSession). */
  devices: { id: string; code: string }[];
  items: RunItem[];
  steps: { index: number; trialNo: number; deviceIds: string[]; itemIndex: number }[];
  /** syncAfter[i]: a telemetry checkpoint after step i. */
  syncAfter: boolean[];
  timing: {
    dwellMs: number;
    gapMs: number;
    resultTimeoutMs: number;
    rejoinTimeoutMs: number;
    readyTimeoutMs: number;
    syncWaitMs: number;
    maxLostInARow: number;
  };
};

export type RunnerDeps = {
  now(): number;
  sleep(ms: number): Promise<void>;
  /** create_latency_test_session + the run's words in it; returns the session and its word ids by word. */
  createSession(deviceId: string): Promise<{ sessionId: string; wordIds: Record<string, string> }>;
  endSession(sessionId: string): Promise<void>;
  insertCommands(rows: CommandRow[]): Promise<string | null>; // error message, or null when sent
  signedUrl(clipName: string): Promise<string | null>;
  newPressId(): string;
  warmupPressId(): string;
  /** Start looking for this press's result (Realtime + a fallback query). */
  watchPress(pressId: string): void;
  /** The result once the phone has seen it, with the phone time it saw it. */
  resultFor(pressId: string): { result: string; seenAt: number } | null;
  markSeen(pressId: string, kind: "press" | "result", at: number): void;
  deviceState(deviceId: string): DeviceState | null;
  syncClock(sessionId: string): Promise<void>;
  log(level: "info" | "warn" | "error", event: string, message: string, extra: { session_id?: string | null; device_id?: string | null; meta?: Record<string, unknown> }): void;
  onProgress(p: Progress): void;
};

export type AbortFlag = { aborted: boolean };

class Stop extends Error {
  status: "aborted" | "error";
  constructor(status: "aborted" | "error", message: string) {
    super(message);
    this.status = status;
  }
}

const POLL_MS = 200;
const KEEP_RESULTS = 200;

export async function runLatencyTest(plan: RunPlan, deps: RunnerDeps, abort: AbortFlag): Promise<RunSummary> {
  const t = plan.timing;
  const run: RunDevice[] = [];
  const wordIds: Record<string, Record<string, string>> = {}; // device id → word → session word id
  const results: TrialResult[] = [];
  const lostByDevice: Record<string, number> = {};
  const lostInARow: Record<string, number> = {};
  const notes: string[] = [];
  const codes = plan.devices.map((d) => d.code);
  const p: Progress = { phase: "starting", step: 0, totalSteps: plan.steps.length, trialNo: 0, word: "", deviceCodes: codes, note: "", results, lostByDevice };
  const progress = (patch: Partial<Progress>) => {
    Object.assign(p, patch);
    deps.onProgress({ ...p, results: results.slice(-KEEP_RESULTS), lostByDevice: { ...lostByDevice } });
  };
  const dev = (id: string) => run.find((d) => d.id === id)!;
  const checkAbort = () => {
    if (abort.aborted) throw new Stop("aborted", "Stopped by the admin");
  };
  const nap = async (ms: number) => {
    const until = deps.now() + ms;
    while (deps.now() < until) {
      checkAbort();
      await deps.sleep(Math.min(POLL_MS, until - deps.now()));
    }
  };
  const waitUntil = async (ok: () => boolean, ms: number) => {
    const until = deps.now() + ms;
    for (;;) {
      if (ok()) return true;
      checkAbort();
      if (deps.now() >= until) return false;
      await deps.sleep(POLL_MS);
    }
  };
  const ready = (id: string) => {
    const s = deps.deviceState(id);
    return !!s && s.online && !s.busy;
  };
  const iso = () => new Date(deps.now()).toISOString();
  const send = async (rows: CommandRow[], what: string) => {
    const err = await deps.insertCommands(rows);
    if (err) throw new Stop("error", `Could not send ${what}: ${err}`);
  };
  const clearRows = (ids: string[]): CommandRow[] =>
    ids.map((id) => ({ device_id: id, session_id: dev(id).sessionId, command_type: "display_chunk", app_sent_at: iso(), payload: { chunk: "" } }));
  const wordRows = (ids: string[], item: RunItem): CommandRow[] =>
    ids.map((id) => ({
      device_id: id,
      session_id: dev(id).sessionId,
      command_type: "display_chunk",
      app_sent_at: iso(),
      payload: { word: item.word, session_word_id: wordIds[id][item.word], chunk: item.chunk, chunk_index: 0, total_chunks: item.totalChunks },
    }));
  const needReady = async (ids: string[]) => {
    if (await waitUntil(() => ids.every(ready), t.readyTimeoutMs)) return;
    const away = ids.filter((id) => !ready(id)).map((id) => dev(id).code);
    throw new Stop("error", `${away.join(" and ")} ${away.length > 1 ? "are" : "is"} offline or busy for over ${Math.round(t.readyTimeoutMs / 1000)} s`);
  };
  // the device's telemetry window: busy "sync" ended after `since`, and it's back
  const synced = (id: string, since: number) => {
    const s = deps.deviceState(id);
    return !!s && s.syncEndedAt > since && s.online && !s.busy;
  };

  let status: RunSummary["status"] = "done";
  let message = "Finished";
  try {
    // ── start ──
    for (const d of plan.devices) {
      checkAbort();
      const s = await deps.createSession(d.id);
      run.push({ id: d.id, code: d.code, sessionId: s.sessionId });
      wordIds[d.id] = s.wordIds;
    }
    const ids = run.map((d) => d.id);
    const pairedAt = deps.now();
    await send(clearRows(ids), "the first clear");
    progress({ phase: "clock", note: "Phone clock sync" });
    await deps.syncClock(run[0].sessionId).catch(() => undefined);
    progress({ phase: "clock", note: "Waiting for the device clock sync" });
    if (!(await waitUntil(() => ids.every((id) => synced(id, pairedAt)), t.syncWaitMs))) {
      const late = ids.filter((id) => !synced(id, pairedAt)).map((id) => dev(id).code);
      notes.push(`No clock sync seen from ${late.join(", ")} before trial 1`);
      await needReady(ids);
    }

    // ── warm-up: one uncounted answer per clip per device (never stored as timing) ──
    if (plan.testType !== "dots") {
      const clips = plan.items.filter((it, i, all) => it.clipName && all.findIndex((x) => x.clipName === it.clipName) === i);
      for (const d of run) {
        for (const it of clips) {
          progress({ phase: "warmup", word: it.word, note: `Warm-up on ${d.code}: ${it.word}` });
          await needReady([d.id]);
          const url = await deps.signedUrl(it.clipName!);
          if (!url) throw new Stop("error", `Could not make a link for the clip ${it.clipName}`);
          const sentAt = deps.now();
          await send([{ device_id: d.id, session_id: d.sessionId, command_type: "latency_test_answer",
            payload: { press_id: deps.warmupPressId(), clip_id: it.clipId, clip_url: url } }], "the warm-up answer");
          const started = await waitUntil(() => {
            const s = deps.deviceState(d.id);
            return !!s && (s.busy === "answer" || s.answerEndedAt > sentAt);
          }, 20000);
          if (!started) throw new Stop("error", `${d.code} didn't run the test answer. Is it on firmware v8.0?`);
          if (!(await waitUntil(() => { const s = deps.deviceState(d.id); return !!s && s.answerEndedAt > sentAt && ready(d.id); }, t.rejoinTimeoutMs + 20000))) {
            throw new Stop("error", `${d.code} didn't come back after the warm-up answer`);
          }
          await nap(t.gapMs);
        }
      }
    }

    // ── trials ──
    for (const step of plan.steps) {
      checkAbort();
      const item = plan.items[step.itemIndex];
      const stepIds = step.deviceIds;
      progress({ phase: "trial", trialNo: step.trialNo, word: item.word, note: stepIds.map((id) => dev(id).code).join(" + ") });
      await needReady(stepIds);

      await send(wordRows(stepIds, item), `"${item.word}"`);
      await nap(t.dwellMs);

      if (plan.testType === "dots") {
        for (const id of stepIds) results.push({ step: step.index, trialNo: step.trialNo, deviceCode: dev(id).code, word: item.word, kind: "word", result: null });
      } else {
        const presses: { id: string; press: string }[] = [];
        const rows: CommandRow[] = [];
        for (const id of stepIds) {
          const url = await deps.signedUrl(item.clipName!);
          if (!url) throw new Stop("error", `Could not make a link for the clip ${item.clipName}`);
          const press = deps.newPressId();
          presses.push({ id, press });
          deps.watchPress(press);
          rows.push({ device_id: id, session_id: dev(id).sessionId, command_type: "latency_test_answer", app_sent_at: iso(),
            payload: { press_id: press, clip_id: item.clipId, clip_url: url, session_word_id: wordIds[id][item.word] } });
        }
        const sentAt = deps.now();
        await send(rows, "the test answer"); // one insert: simultaneous answers leave together
        await waitUntil(() => presses.every((x) => !!deps.resultFor(x.press)), t.resultTimeoutMs);
        const notStarted = new Set<string>();
        for (const x of presses) {
          const r = deps.resultFor(x.press);
          const code = dev(x.id).code;
          if (r) {
            deps.markSeen(x.press, "result", r.seenAt);
            lostInARow[x.id] = 0;
            results.push({ step: step.index, trialNo: step.trialNo, deviceCode: code, word: item.word, kind: "answer", result: r.result, phoneMs: Math.max(0, r.seenAt - sentAt) });
          } else {
            const s = deps.deviceState(x.id);
            const ran = !!s && (s.busy === "answer" || s.answerEndedAt > sentAt);
            const why = ran ? "no result within 40 s" : "the device never started the answer";
            if (!ran) notStarted.add(x.id);
            lostByDevice[code] = (lostByDevice[code] ?? 0) + 1;
            lostInARow[x.id] = (lostInARow[x.id] ?? 0) + 1;
            results.push({ step: step.index, trialNo: step.trialNo, deviceCode: code, word: item.word, kind: "answer", result: null, lost: why });
            deps.log("warn", "latency_trial_lost", `Latency test: no result on ${code} (trial ${step.trialNo}, ${plan.testType}, ${item.word}): ${why}`, {
              session_id: dev(x.id).sessionId, device_id: x.id,
              meta: { press_id: x.press, trial_no: step.trialNo, word: item.word, test_type: plan.testType, cause: ran ? "no_result" : "not_started", devices: run.length },
            });
          }
        }
        // back on Realtime after its upload + telemetry window, before the clear
        // (a device that never started the answer has nothing to come back from)
        for (const x of presses) {
          if (notStarted.has(x.id)) continue;
          await waitUntil(() => { const s = deps.deviceState(x.id); return !!s && s.answerEndedAt > sentAt && ready(x.id); }, t.rejoinTimeoutMs);
        }
        const stuck = presses.find((x) => (lostInARow[x.id] ?? 0) >= t.maxLostInARow);
        if (stuck) throw new Stop("error", `${dev(stuck.id).code} lost ${t.maxLostInARow} answers in a row`);
      }

      await needReady(stepIds);
      await send(clearRows(stepIds), "the clear");
      progress({ step: step.index + 1 });
      await nap(t.gapMs);

      if (plan.syncAfter[step.index]) {
        const since = deps.now();
        progress({ phase: "checkpoint", note: plan.testType === "dots" ? "Waiting for the device's telemetry window" : "Checking the device is back" });
        if (plan.testType === "dots") {
          if (!(await waitUntil(() => ids.every((id) => synced(id, since)), t.syncWaitMs))) {
            const late = ids.filter((id) => !synced(id, since)).map((id) => dev(id).code);
            notes.push(`No telemetry window from ${late.join(", ")} after trial ${step.trialNo}`);
          }
        }
        await needReady(ids);
      }
    }
  } catch (e) {
    if (e instanceof Stop) {
      status = e.status;
      message = e.message;
    } else {
      status = "error";
      message = (e as Error)?.message ?? String(e);
    }
  } finally {
    progress({ phase: "ending", note: "Clearing the dots and ending the test" });
    if (run.length) {
      const err = await deps.insertCommands(clearRows(run.map((d) => d.id))).catch((e) => String(e));
      if (err) notes.push(`The last clear failed: ${err}`);
    }
    for (const d of run) {
      try {
        await deps.endSession(d.sessionId);
      } catch (e) {
        notes.push(`Ending the test on ${d.code} failed: ${(e as Error)?.message ?? e}. It ends next time the admin area opens.`);
      }
    }
    progress({ phase: status, note: message });
  }
  return { status, message, results, lostByDevice, sessions: run.map((d) => d.sessionId), notes };
}
