// mobile/lib/latency-admin.ts
// Admin → Latency: the database and Storage side.
//   - clips in the private latency-clips bucket (migration 32)
//   - stats (get_latency_stats), raw trials and runs (migration 33)
//   - devices for a run: online (presence) + v8.0 (it has sent a clock sync)
//   - test sessions: create_latency_test_session / end_latency_test_session
//     (migration 30), and ending a run the app never ended (app killed)
// Admin only: every function here is refused for teachers by the database.

import { supabase } from "./supabase";
import { newId } from "./outbox";
import { logEvent } from "./logger";
import { parseClipName, type ClipName, type RunRow } from "./latency-plan";
import { mergeTrials, type Row, type StatRow, type Trial } from "./latency-data";

const BUCKET = "latency-clips";
export const SIGNED_URL_SECONDS = 120; // fresh for every trial; the device downloads once and caches

export type Clip = ClipName & { size: number | null; createdAt: string | null };

export async function listClips(): Promise<Clip[]> {
  const { data, error } = await supabase.storage.from(BUCKET).list("", { limit: 500, sortBy: { column: "created_at", order: "desc" } });
  if (error) throw error;
  const out: Clip[] = [];
  for (const f of data ?? []) {
    const c = parseClipName(f.name);
    if (!c) continue;
    const meta = (f.metadata ?? {}) as { size?: number };
    out.push({ ...c, size: typeof meta.size === "number" ? meta.size : null, createdAt: f.created_at ?? null });
  }
  return out;
}

export async function uploadClip(name: string, bytes: Uint8Array): Promise<void> {
  const body = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const { error } = await supabase.storage.from(BUCKET).upload(name, body, { contentType: "audio/wav", upsert: false });
  if (error) throw error;
}

export async function clipSignedUrl(name: string): Promise<string | null> {
  const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(name, SIGNED_URL_SECONDS);
  if (error || !data?.signedUrl) return null;
  return data.signedUrl;
}

export type LatencyFilters = {
  from?: string;
  to?: string;
  device_id?: string;
  session_id?: string;
  is_test?: boolean;
  test_type?: string;
  active_devices?: number;
};

export async function fetchStats(f: LatencyFilters): Promise<StatRow[]> {
  const { data, error } = await supabase.rpc("get_latency_stats", { p_filters: f });
  if (error) throw error;
  return ((data ?? []) as StatRow[]).map((r) => ({ ...r, n: Number(r.n) }));
}

export async function fetchTrials(f: LatencyFilters): Promise<Trial[]> {
  const [c, a] = await Promise.all([
    supabase.rpc("get_latency_command_trials", { p_filters: { ...f, limit: 20000 } }),
    supabase.rpc("get_latency_answer_trials", { p_filters: { ...f, limit: 20000 } }),
  ]);
  if (c.error) throw c.error;
  if (a.error) throw a.error;
  return mergeTrials((c.data ?? []) as Row[], (a.data ?? []) as Row[]);
}

export async function fetchRuns(limit = 200): Promise<RunRow[]> {
  const { data, error } = await supabase.rpc("get_latency_runs", { p_limit: limit });
  if (error) throw error;
  return (data ?? []) as RunRow[];
}

export type DeviceRow = { id: string; device_code: string; v8: boolean };

/** Every device, with whether it has ever sent a clock sync (only firmware v8.0 does). */
export async function fetchDevices(): Promise<DeviceRow[]> {
  const [d, s] = await Promise.all([
    supabase.rpc("list_pairing_devices"),
    supabase.from("device_clock_syncs").select("device_id").eq("source", "device").order("created_at", { ascending: false }).limit(1000),
  ]);
  if (d.error) throw d.error;
  const v8 = new Set(((s.data ?? []) as { device_id: string | null }[]).map((r) => r.device_id));
  return ((d.data ?? []) as { id: string; device_code: string }[])
    .map((r) => ({ id: r.id, device_code: r.device_code, v8: v8.has(r.id) }))
    .sort((x, y) => x.device_code.localeCompare(y.device_code));
}

/** A test session on this device (paired to TEST01) with the run's words in it. */
export async function createTestSession(deviceId: string, testType: string, words: string[]): Promise<{ sessionId: string; wordIds: Record<string, string> }> {
  const { data, error } = await supabase.rpc("create_latency_test_session", { p_device: deviceId, p_test_type: testType });
  if (error) throw error;
  const sessionId = (data as { session_id: string }).session_id;
  activeRunSessions.add(sessionId);
  const unique = [...new Set(words)];
  const rows = unique.map((word, i) => ({ id: newId(), session_id: sessionId, word, order_index: i }));
  const { error: wErr } = await supabase.from("session_words").insert(rows);
  if (wErr) {
    // the caller ends what it created; make sure this one is known
    const e = new Error(`Could not add the words: ${wErr.message}`) as Error & { sessionId?: string };
    e.sessionId = sessionId;
    throw e;
  }
  return { sessionId, wordIds: Object.fromEntries(rows.map((r) => [r.word, r.id])) };
}

export async function endTestSession(sessionId: string): Promise<void> {
  const { error } = await supabase.rpc("end_latency_test_session", { p_session: sessionId });
  if (error) throw error;
  activeRunSessions.delete(sessionId);
}

/** Test sessions a run on THIS phone is using right now (never ended as orphans). */
export const activeRunSessions = new Set<string>();

/**
 * Runs this admin started that were never ended (the app was killed or lost
 * its connection mid-run): clear the dots and end them, so the device goes
 * back to its learner. Returns how many were ended.
 */
export async function endOrphanRuns(): Promise<number> {
  const { data: auth } = await supabase.auth.getUser();
  const me = auth.user?.id;
  if (!me) return 0;
  let runs: RunRow[];
  try {
    runs = await fetchRuns(50);
  } catch {
    return 0; // not an admin, or offline
  }
  let n = 0;
  for (const r of runs) {
    if (r.ended_at || r.started_by !== me || activeRunSessions.has(r.session_id)) continue;
    if (r.device_id) {
      await supabase.from("device_commands").insert({
        device_id: r.device_id, session_id: r.session_id, command_type: "display_chunk",
        app_sent_at: new Date().toISOString(), payload: { chunk: "" },
      });
    }
    const { error } = await supabase.rpc("end_latency_test_session", { p_session: r.session_id });
    if (!error) {
      n++;
      logEvent("warn", "latency_test_recovered", `Latency test on ${r.device_code ?? "a device"} was left open (app closed); ended now`, {
        session_id: r.session_id, device_id: r.device_id,
      });
    }
  }
  return n;
}
