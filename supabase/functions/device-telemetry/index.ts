// supabase/functions/device-telemetry/index.ts
// Braille D.O.T.S. — timing and button-count batches from the device (v1)
// Needs migration 30. Firmware v8.0+ (docs/answer-timing-plan.md).
//
// ESP32 → POST JSON to:
//   https://<project>.supabase.co/functions/v1/device-telemetry?device=<device uuid>
//   headers: Authorization: Bearer <anon key>, Content-Type: application/json,
//            x-device-secret: <secret>   (same check as grade-answer)
//   body: { "firmware_version": "v8.0",            (optional, for every item)
//           "items": [ ... up to 50 ... ] }
//
// Times are epoch milliseconds on the device clock. A time more than 24 h
// from the server's is stored as null and the press is marked
// clock_synced = false. Items:
//
//   answer_started   press_id, press_at, session_word_id, firmware_version
//   answer_timing    press_id, release_at, upload_done_at, device_result_at
//                    (+ session_word_id if grade-answer never saw the press)
//   button_counts    session_word_id, next_presses, back_presses, edge_presses,
//                    page_changes, answer_taps, answer_holds
//   command_timing   command_id, device_received_at, displayed_at
//   clock_sync       t0 (device send time) → the response carries
//                    clock: { t0, t1, t2 } (server receive / reply, epoch ms)
//   clock_sync_result t0, t1, t2, t3 of a finished sync → device_clock_syncs
//
// Optional on answer_*, command_timing: rssi_dbm, active_devices,
// clock_offset_ms, clock_rtt_ms (answer_* only), clock_synced: false.
//
// Ownership: a press already saved must be this device's; otherwise the
// session word's session must include the learner (the one this device
// answered that word as, else the one it's paired to now); a command must be
// addressed to this device. Refused items are reported, not retried.
//
// Response 200: { ok, server_time_ms, clock, results: [{ i, type, ok, error? }] }
// Response 503: same body, when a database write failed: send the batch
//               again (every write is safe to repeat).
// One 'latency' row goes to system_logs per word part whose dots went up
// (the first time its command_timing arrives).
//
// Never affects grading: a failure here only means missing timing rows.

import { createClient } from "npm:@supabase/supabase-js@2";
import { checkDeviceSecret } from "../_shared/device-auth.ts";
import { asUuid, defined, epochMs, msBetween } from "../_shared/latency.ts";
import { studentCode } from "../_shared/student-code.ts";

const MAX_ITEMS = 50;
const MAX_BODY_BYTES = 64 * 1024;

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
);

async function log(
  level: "info" | "warn" | "error",
  event: string,
  message: string,
  extra: { device_id?: string | null; session_id?: string | null; meta?: Record<string, unknown> } = {},
) {
  const { error } = await supabase.from("system_logs").insert({
    level,
    source: "server",
    event,
    message: message.slice(0, 500),
    device_id: extra.device_id ?? null,
    session_id: extra.session_id || null,
    meta: extra.meta ?? {},
  });
  if (error) console.error("log failed:", error.message);
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

type Item = Record<string, unknown> & { type?: unknown };
type ItemResult = { i: number; type: string; ok: boolean; error?: string };

// An item is refused (bad data / not this device's): reported, not retried
class Refused extends Error {}
// A database write failed: the batch should be sent again
class DbError extends Error {}

function intIn(v: unknown, min: number, max: number, what: string): number | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) throw new Refused(`${what} out of range`);
  return v;
}
function numIn(v: unknown, min: number, max: number, what: string): number | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) throw new Refused(`${what} out of range`);
  return v;
}

Deno.serve(async (req) => {
  const t1 = Date.now(); // clock sync: server receive time
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  const deviceId = asUuid(new URL(req.url).searchParams.get("device"));
  if (!deviceId) return json({ error: "missing ?device=" }, 400);

  // ── Same device check as grade-answer (AUDIT 3.4) ─────────────────────
  const auth = await checkDeviceSecret(supabase, deviceId, req);
  if (!auth.ok) {
    await log("warn", "telemetry_rejected", `Telemetry refused: ${auth.reason}`, { device_id: deviceId });
    return json({ error: "forbidden" }, 403);
  }

  let body: { items?: unknown; firmware_version?: unknown };
  try {
    const text = await req.text();
    if (text.length > MAX_BODY_BYTES) throw new Error("too large");
    body = JSON.parse(text);
  } catch {
    await log("warn", "telemetry_rejected", "Telemetry refused: body is not JSON or too large", { device_id: deviceId });
    return json({ error: "bad body" }, 400);
  }
  const items = Array.isArray(body?.items) ? (body.items as Item[]) : null;
  if (!items || items.length > MAX_ITEMS) {
    await log("warn", "telemetry_rejected", `Telemetry refused: items must be a list of at most ${MAX_ITEMS}`, {
      device_id: deviceId,
      meta: { count: Array.isArray(body?.items) ? (body.items as unknown[]).length : null },
    });
    return json({ error: `items: at most ${MAX_ITEMS}` }, 400);
  }
  const batchFirmware = typeof body.firmware_version === "string" ? body.firmware_version.slice(0, 32) : undefined;

  const { data: device, error: devErr } = await supabase
    .from("devices")
    .select("id, device_code, paired_student_id")
    .eq("id", deviceId)
    .maybeSingle();
  if (devErr) return json({ error: devErr.message }, 503);
  if (!device) {
    await log("warn", "telemetry_rejected", "Telemetry refused: unknown device", { device_id: deviceId });
    return json({ error: "unknown device" }, 403);
  }

  const ctx = new Batch(deviceId, device.device_code as string, device.paired_student_id as string | null, batchFirmware);
  const results: ItemResult[] = [];
  let clock: { t0: number | null; t1: number; t2?: number } | null = null;
  let dbFailed = false;

  for (let i = 0; i < items.length; i++) {
    const item = items[i] ?? {};
    const type = typeof item.type === "string" ? item.type : "?";
    try {
      switch (type) {
        case "answer_started":
          await ctx.press(item, "started");
          break;
        case "answer_timing":
          await ctx.press(item, "timing");
          break;
        case "button_counts":
          await ctx.buttonCounts(item);
          break;
        case "command_timing":
          await ctx.commandTiming(item);
          break;
        case "clock_sync":
          clock = { t0: typeof item.t0 === "number" ? item.t0 : null, t1 };
          break;
        case "clock_sync_result":
          await ctx.clockSyncResult(item);
          break;
        default:
          throw new Refused("unknown item type");
      }
      results.push({ i, type, ok: true });
    } catch (e) {
      if (e instanceof Refused) {
        results.push({ i, type, ok: false, error: e.message });
      } else {
        dbFailed = true;
        results.push({ i, type, ok: false, error: "database error" });
        ctx.failures.push(`${type}: ${(e as Error).message}`);
      }
    }
  }

  const refused = results.filter((r) => !r.ok && r.error !== "database error");
  if (refused.length) {
    await log("warn", "telemetry_item_rejected", `${refused.length} telemetry item(s) refused from ${ctx.deviceCode}`, {
      device_id: deviceId,
      meta: { refused: refused.slice(0, 10) },
    });
  }
  if (ctx.failures.length) {
    await log("warn", "telemetry_failed", `Telemetry not saved from ${ctx.deviceCode}: ${ctx.failures[0]}`.slice(0, 500), {
      device_id: deviceId,
      meta: { failures: ctx.failures.slice(0, 10) },
    });
  }

  const t2 = Date.now(); // clock sync: server reply time (as late as possible)
  if (clock) clock.t2 = t2;
  return json({ ok: !dbFailed, server_time_ms: t2, clock, results }, dbFailed ? 503 : 200);
});

// ── One batch ─────────────────────────────────────────────────────────────────

type WordInfo = { id: string; session_id: string; word: string };

class Batch {
  failures: string[] = [];
  private now = Date.now();
  private words = new Map<string, WordInfo | null>();
  private names = new Map<string, string | null>();

  constructor(
    public deviceId: string,
    public deviceCode: string,
    private pairedStudentId: string | null,
    private firmware: string | undefined,
  ) {}

  // a device time → ISO; marks the press unsynced if it was > 24 h off
  private time(v: unknown, bad: { v: boolean }) {
    const r = epochMs(v, this.now);
    if (r.bad) bad.v = true;
    return r.iso ?? undefined;
  }

  private async word(id: string): Promise<WordInfo | null> {
    if (!this.words.has(id)) {
      const { data, error } = await supabase.from("session_words").select("id, session_id, word").eq("id", id).maybeSingle();
      if (error) throw new DbError(error.message);
      this.words.set(id, (data as WordInfo | null) ?? null);
    }
    return this.words.get(id)!;
  }

  // The learner this device answered the word as: from a press already
  // saved for (device, word), else the learner it's paired to now. Must be
  // in the word's session.
  private async learnerFor(w: WordInfo): Promise<string> {
    const { data: prev, error } = await supabase
      .from("answer_timings")
      .select("student_id")
      .eq("device_id", this.deviceId)
      .eq("session_word_id", w.id)
      .not("student_id", "is", null)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw new DbError(error.message);
    const student = (prev?.student_id as string | undefined) ?? this.pairedStudentId;
    if (!student) throw new Refused("device isn't paired to a learner");
    const { data: inSession, error: e2 } = await supabase
      .from("session_students")
      .select("student_id")
      .eq("session_id", w.session_id)
      .eq("student_id", student)
      .maybeSingle();
    if (e2) throw new DbError(e2.message);
    if (!inSession) throw new Refused("the device's learner isn't in that session");
    return student;
  }

  async code(studentId: string | null): Promise<string> {
    if (!studentId) return this.deviceCode;
    if (!this.names.has(studentId)) {
      const { data } = await supabase.from("students").select("full_name").eq("id", studentId).maybeSingle();
      this.names.set(studentId, (data?.full_name as string | undefined) ?? null);
    }
    return studentCode(studentId, this.names.get(studentId));
  }

  // answer_started / answer_timing → answer_timings (by press_id)
  async press(item: Item, kind: "started" | "timing") {
    const pressId = asUuid(item.press_id);
    if (!pressId) throw new Refused("press_id must be a uuid");
    const bad = { v: item.clock_synced === false };
    const fields = defined({
      press_at: kind === "started" ? this.time(item.press_at, bad) : undefined,
      release_at: kind === "timing" ? this.time(item.release_at, bad) : undefined,
      upload_done_at: kind === "timing" ? this.time(item.upload_done_at, bad) : undefined,
      device_result_at: kind === "timing" ? this.time(item.device_result_at, bad) : undefined,
      firmware_version: typeof item.firmware_version === "string" ? item.firmware_version.slice(0, 32) : this.firmware,
      rssi_dbm: intIn(item.rssi_dbm, -127, 0, "rssi_dbm"),
      active_devices: intIn(item.active_devices, 1, 8, "active_devices"),
      clock_offset_ms: numIn(item.clock_offset_ms, -1e9, 1e9, "clock_offset_ms"),
      clock_rtt_ms: numIn(item.clock_rtt_ms, 0, 600000, "clock_rtt_ms"),
    });
    // only ever set false: a later item can't mark a bad press as synced
    if (bad.v) Object.assign(fields, { clock_synced: false });

    const update = async () => {
      const { data: row, error } = await supabase
        .from("answer_timings").select("device_id").eq("press_id", pressId).maybeSingle();
      if (error) throw new DbError(error.message);
      if (!row) return false;
      if (row.device_id && row.device_id !== this.deviceId) throw new Refused("press belongs to another device");
      const { error: upErr } = await supabase.from("answer_timings").update(fields).eq("press_id", pressId);
      if (upErr) throw new DbError(upErr.message);
      return true;
    };
    if (await update()) return;

    // Not saved yet (grade-answer never saw it): needs the session word
    const swId = asUuid(item.session_word_id);
    if (!swId) throw new Refused("unknown press and no session_word_id");
    const w = await this.word(swId);
    if (!w) throw new Refused("unknown session word");
    const student = await this.learnerFor(w);
    const { error } = await supabase.from("answer_timings").insert({
      press_id: pressId,
      device_id: this.deviceId,
      session_id: w.session_id,
      session_word_id: w.id,
      student_id: student,
      ...fields,
    });
    if (error?.code === "23505") {
      if (await update()) return; // grade-answer saved it in the meantime
    }
    if (error) throw new DbError(error.message);
  }

  // button_counts → word_button_counts (latest values for this word)
  async buttonCounts(item: Item) {
    const swId = asUuid(item.session_word_id);
    if (!swId) throw new Refused("session_word_id must be a uuid");
    const w = await this.word(swId);
    if (!w) throw new Refused("unknown session word");
    const student = await this.learnerFor(w);
    const n = (k: string) => intIn(item[k], 0, 100000, k) ?? 0;
    const { error } = await supabase.from("word_button_counts").upsert({
      session_id: w.session_id,
      session_word_id: w.id,
      student_id: student,
      device_id: this.deviceId,
      next_presses: n("next_presses"),
      back_presses: n("back_presses"),
      edge_presses: n("edge_presses"),
      page_changes: n("page_changes"),
      answer_taps: n("answer_taps"),
      answer_holds: n("answer_holds"),
    }, { onConflict: "session_word_id,student_id" });
    if (error) throw new DbError(error.message);
  }

  // command_timing → device_commands C3 / C4, and the 'latency' log row
  async commandTiming(item: Item) {
    const id = asUuid(item.command_id);
    if (!id) throw new Refused("command_id must be a uuid");
    const { data: cmd, error } = await supabase
      .from("device_commands")
      .select("id, device_id, session_id, command_type, payload, created_at, app_sent_at, displayed_at")
      .eq("id", id)
      .maybeSingle();
    if (error) throw new DbError(error.message);
    if (!cmd) throw new Refused("unknown command");
    if (cmd.device_id !== this.deviceId) throw new Refused("command is for another device");

    const bad = { v: false };
    const fields = defined({
      device_received_at: this.time(item.device_received_at, bad),
      displayed_at: this.time(item.displayed_at, bad),
      rssi_dbm: intIn(item.rssi_dbm, -127, 0, "rssi_dbm"),
      active_devices: intIn(item.active_devices, 1, 8, "active_devices"),
    });
    if (Object.keys(fields).length === 0) return;
    const { error: upErr } = await supabase.from("device_commands").update(fields).eq("id", id);
    if (upErr) throw new DbError(upErr.message);

    // one log row per part shown, the first time (a re-sent batch doesn't repeat it)
    const payload = (cmd.payload ?? {}) as Record<string, unknown>;
    const chunk = typeof payload.chunk === "string" ? payload.chunk : "";
    if (!fields.displayed_at || cmd.displayed_at || !chunk) return;
    await this.dotsLog(cmd, payload, fields.device_received_at ?? null, fields.displayed_at);
  }

  // "B01 · 'cat' → dots up in 412 ms": from the teacher sending it (C1) when
  // the app recorded that, else from the command being saved (C2)
  private async dotsLog(
    cmd: Record<string, unknown>,
    payload: Record<string, unknown>,
    c3: string | null,
    c4: string,
  ) {
    try {
      const c1 = (cmd.app_sent_at as string | null) ?? null;
      const c2 = cmd.created_at as string;
      const total = msBetween(c1 ?? c2, c4);
      const code = await this.code(this.pairedStudentId);
      const word = String(payload.word ?? payload.chunk ?? "").toLowerCase();
      const parts = typeof payload.chunk_index === "number" ? ` (part ${payload.chunk_index + 1})` : "";
      await log(
        "info",
        "latency",
        `${code} · '${word}'${parts} → dots up in ${total ?? "?"} ms${c1 ? "" : " (from the server)"}`,
        {
          device_id: this.deviceId,
          session_id: (cmd.session_id as string | null) ?? null,
          meta: {
            kind: "dots",
            student: code,
            command_id: cmd.id,
            command_type: cmd.command_type,
            session_word_id: payload.session_word_id ?? null,
            chunk_index: payload.chunk_index ?? null,
            measured_from: c1 ? "app_sent_at" : "created_at",
            word_to_dots_ms: msBetween(c1, c4), // C4 − C1
            app_to_server_ms: msBetween(c1, c2), // C2 − C1
            command_delivery_ms: msBetween(c2, c3), // C3 − C2
            send_to_dots_ms: msBetween(c2, c4), // C4 − C2
            dots_raise_ms: msBetween(c3, c4), // C4 − C3
          },
        },
      );
    } catch (e) {
      console.error("dots log failed:", e);
    }
  }

  // clock_sync_result → device_clock_syncs
  async clockSyncResult(item: Item) {
    const nums = ["t0", "t1", "t2", "t3"].map((k) => item[k]);
    if (!nums.every((v) => typeof v === "number" && Number.isFinite(v))) throw new Refused("t0..t3 must be numbers");
    const [t0, t1, t2, t3] = nums as number[];
    const near = (v: number) => Math.abs(v - this.now) <= 86_400_000;
    if (!near(t1) || !near(t2)) throw new Refused("t1 / t2 are not recent server times");
    if (!near(t0) || !near(t3)) throw new Refused("device clock not synced (more than 24 h off)");
    if (t2 < t1 || t3 < t0 || t3 - t0 > 60000) throw new Refused("times out of order");
    const session = asUuid(item.session_id);
    const row = {
      source: "device",
      device_id: this.deviceId,
      t0_client: new Date(t0).toISOString(),
      t1_server: new Date(t1).toISOString(),
      t2_server: new Date(t2).toISOString(),
      t3_client: new Date(t3).toISOString(),
    };
    let { error } = await supabase.from("device_clock_syncs").insert({ ...row, session_id: session });
    if (error?.code === "23503") ({ error } = await supabase.from("device_clock_syncs").insert(row)); // unknown session
    if (error?.code === "23505") return; // the same sync, sent again
    if (error) throw new DbError(error.message);
  }
}
