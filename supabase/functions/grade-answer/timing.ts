// supabase/functions/grade-answer/timing.ts
// Answer timing for grade-answer (migration 30). Used ONLY when the request
// carries x-press-id (firmware v8.0+). Without it, readTiming() returns null
// and grade-answer does exactly what it did before.
//
//   T2  beginTiming(): writes the press row as soon as the device is
//       verified, before the grade, so the dashboard gets the press over
//       Realtime without waiting for Groq. The Supabase gateway buffers the
//       whole request body before it starts the function (tested
//       2026-12-11), so T2 is about the END of the upload, not the press.
//       The live "answering" timer comes from presence/broadcast instead.
//   T6  function_received_at: grade-answer started. Same caveat: the
//       recording has already reached the gateway, so T6 ≈ end of upload.
//       audio_received_at: the function has read the whole (buffered) body
//   T7 / T8 around the Groq call, T9 after word_attempts is saved
//   finishTiming(): after the response is sent, fills in T6–T9, the result
//       and answer_attempt_id, and writes one 'latency' log row.
//
// Nothing here can change or delay a grade: every write is in try/catch, the
// first runs alongside reading the body, the last after the response is returned.
// Failures go to system_logs (event latency_write_failed).

import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { asUuid, defined, epochMs, msBetween } from "../_shared/latency.ts";
import { studentCode } from "../_shared/student-code.ts";

export type Timing = {
  pressId: string;
  pressAt: string | null; // T1 (x-press-at)
  clockSynced: boolean;
  t6: string;
  t2?: string;
  audioReceivedAt?: string;
  audioDurationMs?: number | null;
  t7?: string;
  t8?: string;
  t9?: string;
  deviceId?: string;
  sessionId?: string;
  sessionWordId?: string | null;
  studentId?: string;
  word?: string;
  result?: "correct" | "wrong" | "review" | "error" | "no_word";
  attemptNo?: number;
  early?: Promise<void>;
};

type Logger = (
  level: "info" | "warn" | "error",
  event: string,
  message: string,
  extra?: { device_id?: string | null; session_id?: string | null; meta?: Record<string, unknown> },
) => Promise<void>;

export const nowIso = () => new Date().toISOString();

/** null = no x-press-id: no timing at all (v7.9 and older). */
export function readTiming(req: Request): Timing | null {
  const pressId = asUuid(req.headers.get("x-press-id"));
  if (!pressId) return null;
  const now = Date.now();
  const at = epochMs(req.headers.get("x-press-at"), now);
  return {
    pressId,
    pressAt: at.iso,
    clockSynced: at.iso !== null, // missing or > 24 h off → clock not synced
    t6: new Date(now).toISOString(),
  };
}

/** Length of a WAV recording in ms, from its header (null if not a WAV). */
export function wavDurationMs(a: Uint8Array): number | null {
  if (a.length <= 44 || String.fromCharCode(a[0], a[1], a[2], a[3]) !== "RIFF") return null;
  const v = new DataView(a.buffer, a.byteOffset, a.byteLength);
  const channels = v.getUint16(22, true);
  const rate = v.getUint32(24, true);
  const bits = v.getUint16(34, true);
  const bytesPerSec = (rate * channels * bits) / 8;
  return bytesPerSec > 0 ? Math.round(((a.length - 44) / bytesPerSec) * 1000) : null;
}

/** T2: the press row, written before the grade (≈ end of upload: the gateway buffers the body). */
export function beginTiming(
  supabase: SupabaseClient,
  t: Timing,
  deviceId: string,
  swParam: string | null,
  log: Logger,
) {
  t.deviceId = deviceId;
  t.early = (async () => {
    try {
      const [dev, sw] = await Promise.all([
        supabase.from("devices").select("paired_student_id").eq("id", deviceId).maybeSingle(),
        swParam
          ? supabase.from("session_words").select("id, session_id").eq("id", swParam).maybeSingle()
          : Promise.resolve({ data: null }),
      ]);
      t.t2 = nowIso();
      const row = defined({
        press_id: t.pressId,
        device_id: deviceId,
        press_at: t.pressAt ?? undefined,
        press_event_received_at: t.t2,
        function_received_at: t.t6,
        clock_synced: t.clockSynced ? undefined : false,
        student_id: (dev.data?.paired_student_id as string | null) ?? undefined,
        session_word_id: (sw.data?.id as string | undefined) ?? undefined,
        session_id: (sw.data?.session_id as string | undefined) ?? undefined,
      });
      const { error } = await supabase.from("answer_timings").upsert(row, { onConflict: "press_id" });
      if (error) throw new Error(error.message);
    } catch (e) {
      await log("warn", "latency_write_failed", `Press timing not saved: ${(e as Error).message}`, {
        device_id: deviceId,
        meta: { press_id: t.pressId, step: "press" },
      });
    }
  })();
}

/** After the response: T6–T9, result, attempt id, and the 'latency' log row. */
export async function finishTiming(supabase: SupabaseClient, t: Timing, status: number, log: Logger) {
  try {
    await t.early;
    const result = t.result ?? (status >= 400 ? "error" : undefined);

    let attemptId: string | undefined;
    if (t.sessionWordId && t.studentId && t.attemptNo) {
      const { data } = await supabase
        .from("answer_attempts")
        .select("id")
        .eq("session_word_id", t.sessionWordId)
        .eq("student_id", t.studentId)
        .eq("attempt_no", t.attemptNo)
        .maybeSingle();
      attemptId = (data?.id as string | undefined) ?? undefined;
    }

    const times = defined({
      press_id: t.pressId,
      device_id: t.deviceId,
      function_received_at: t.t6,
      audio_received_at: t.audioReceivedAt,
      audio_duration_ms: t.audioDurationMs ?? undefined,
      stt_started_at: t.t7,
      stt_finished_at: t.t8,
      result_saved_at: t.t9,
      result,
    });
    const ids = defined({
      session_id: asUuid(t.sessionId) ?? undefined,
      session_word_id: t.sessionWordId ?? undefined,
      student_id: t.studentId,
      answer_attempt_id: attemptId,
    });
    let { error } = await supabase.from("answer_timings").upsert({ ...times, ...ids }, { onConflict: "press_id" });
    if (error && (error.code === "23503" || error.code === "22P02")) {
      // an id that doesn't exist (e.g. a queued answer's ?session=): keep the times
      ({ error } = await supabase.from("answer_timings").upsert(times, { onConflict: "press_id" }));
    }
    if (error) throw new Error(error.message);

    if (result === "correct" || result === "wrong" || result === "review") {
      await latencyLog(supabase, t, result, attemptId, log);
    }
  } catch (e) {
    await log("warn", "latency_write_failed", `Answer timing not saved: ${(e as Error).message}`, {
      device_id: t.deviceId ?? null,
      session_id: asUuid(t.sessionId),
      meta: { press_id: t.pressId, step: "result" },
    });
  }
}

// "B01 · 'cat' answer → Groq 'correct' in 0.9 s (Groq 640 ms)"
// The time is from the whole recording arriving to the grade being saved
// (same server clock). Every duration is in meta, in ms.
async function latencyLog(
  supabase: SupabaseClient,
  t: Timing,
  result: string,
  attemptId: string | undefined,
  log: Logger,
) {
  let name: string | null = null;
  if (t.studentId) {
    const { data } = await supabase.from("students").select("full_name").eq("id", t.studentId).maybeSingle();
    name = (data?.full_name as string | undefined) ?? null;
  }
  const code = studentCode(t.studentId, name);
  const verdict = msBetween(t.audioReceivedAt, t.t9);
  const stt = msBetween(t.t7, t.t8);
  const word = (t.word ?? "").toLowerCase();
  await log(
    "info",
    "latency",
    `${code} · '${word}' answer → Groq '${result}'` +
      (verdict !== null ? ` in ${(verdict / 1000).toFixed(1)} s` : "") +
      (stt !== null ? ` (Groq ${stt} ms)` : ""),
    {
      device_id: t.deviceId ?? null,
      session_id: asUuid(t.sessionId),
      meta: {
        kind: "answer",
        student: code,
        press_id: t.pressId,
        session_word_id: t.sessionWordId ?? null,
        student_id: t.studentId ?? null,
        answer_attempt_id: attemptId ?? null,
        attempt_no: t.attemptNo ?? null,
        result,
        clock_synced: t.clockSynced,
        audio_duration_ms: t.audioDurationMs ?? null,
        press_to_server_ms: msBetween(t.pressAt, t.t2), // T2 − T1 (crosses clocks)
        upload_ms: msBetween(t.t6, t.audioReceivedAt), // T6 → body read (gateway already buffered it: no speaking, no upload)
        backend_ms: verdict, // audio received → T9
        stt_ms: stt, // T8 − T7
        save_ms: msBetween(t.t8, t.t9), // T9 − T8
        function_total_ms: msBetween(t.t6, t.t9), // T9 − T6
        press_to_saved_ms: msBetween(t.pressAt, t.t9), // T9 − T1 (crosses clocks)
      },
    },
  );
}
