// mobile/lib/device-presence.ts   (needs firmware v7.1+)
// Live "who's online" for the D.O.T.S. devices.
//
// Each device, on the Realtime channel "dots-presence":
//   - joins presence (key = its UUID) → we hear about it immediately
//   - broadcasts "alive" every 3 s: { id, code, showing: "CAT", busy? }
//
// A device is OFFLINE when we haven't heard "alive" for 10 s
// (45 s if it said busy:"answer" — it closes its connection on purpose
// while uploading an answer). This catches real power cuts in ~10 s,
// instead of waiting 30–60 s for the server to notice.
// (Devices that never send "alive" — older firmware — fall back to the
// server's presence leave, which is slower but still correct.)
//
// This module (started once, by the OfflineBanner):
//   - keeps devices.status in the database honest ("connected" / "offline")
//   - tells listeners (the session screen) when a device goes offline or
//     comes back, with what it's showing, so the word can be re-sent
//   - (firmware v8.0) tells them when a learner presses ANSWER: the
//     "answering" message carries press_id / press_at for the live timer
//
// busy is "answer" (answer upload) or, from firmware v8.0, "sync" (a short
// telemetry window). Either way the device closes its connection on purpose,
// so it's AWAY: a word sent then is missed (lib/missed-words.ts).

import { supabase } from "./supabase";

type Info = {
  code?: string;
  showing?: string;
  busy?: string;
  // firmware v8.0, in the busy "answer" message:
  press_id?: string;
  press_at?: number; // epoch ms, device clock (left out when it has no clock)
  session_word_id?: string;
  firmware_version?: string;
  test?: boolean; // a latency test answer (admin Test Mode): no timer
};

export type PresenceEvent =
  | {
      type: "online";
      deviceId: string;
      code: string;
      showing: string;
      wasOffline: boolean;
      /** It went quiet for an answer upload (firmware v7.2+ clears its display then). */
      afterAnswer: boolean;
      /** It went quiet for a telemetry window (busy "sync", firmware v8.0). */
      afterSync: boolean;
    }
  | { type: "offline"; deviceId: string; code: string }
  | {
      /** A learner pressed ANSWER (firmware v8.0). Once per press_id; never for test answers. */
      type: "answering";
      deviceId: string;
      pressId: string;
      pressAt: number | null;
      sessionWordId: string | null;
      /** Phone time (ms) the message arrived. */
      receivedAt: number;
    };

const ALIVE_TIMEOUT_MS = 10000; // no "alive" this long → offline
const BUSY_TIMEOUT_MS = 45000;  // …or this long while it uploads an answer
const CHECK_EVERY_MS = 2000;
const LEAVE_GRACE_MS = 8000;    // fallback for devices without "alive"
const AFTER_ANSWER_MS = 15000;  // a rejoin this soon after an answer upload is "after an answer"
const AFTER_SYNC_MS = 15000;    // …and after a telemetry window, "after a sync"

type Dev = {
  online: boolean;
  everOnline: boolean; // seen online before in this app run
  sendsAlive: boolean; // has sent at least one "alive" (firmware v7.1+)
  lastSeen: number;
  busy: string; // "" = not busy, "answer", "sync"
  answerEndedAt: number; // when it last stopped being busy with an answer (0 = never)
  syncEndedAt: number; // …with a telemetry window
  code: string;
  showing: string;
};

const devs = new Map<string, Dev>();
const listeners = new Set<(e: PresenceEvent) => void>();
let started = false;
let synced = false;

// The "answering" message comes twice (presence update + alive broadcast):
// one event per press_id
const seenPresses: string[] = [];
const SEEN_PRESSES_MAX = 200;

function noteAnswering(deviceId: string, info: Info) {
  if (info.busy !== "answer" || !info.press_id || info.test) return; // v7.9: no press_id → no timer
  if (seenPresses.includes(info.press_id)) return;
  seenPresses.push(info.press_id);
  if (seenPresses.length > SEEN_PRESSES_MAX) seenPresses.shift();
  emit({
    type: "answering",
    deviceId,
    pressId: info.press_id,
    pressAt: typeof info.press_at === "number" ? info.press_at : null,
    sessionWordId: info.session_word_id ?? null,
    receivedAt: Date.now(),
  });
}

// ── Latency Test Mode (admin): test answers, kept apart from the events
// above so the teacher screens never see them ──
export type TestAnsweringEvent = { deviceId: string; pressId: string; receivedAt: number };
const testListeners = new Set<(e: TestAnsweringEvent) => void>();
const seenTestPresses: string[] = [];

function noteTestAnswering(deviceId: string, info: Info) {
  if (info.busy !== "answer" || !info.press_id || !info.test) return;
  if (seenTestPresses.includes(info.press_id)) return;
  seenTestPresses.push(info.press_id);
  if (seenTestPresses.length > SEEN_PRESSES_MAX) seenTestPresses.shift();
  const e = { deviceId, pressId: info.press_id, receivedAt: Date.now() };
  testListeners.forEach((fn) => {
    try {
      fn(e);
    } catch (err) {
      console.warn("test answer listener failed:", err);
    }
  });
}

/** Admin Test Mode: a device started a latency test answer (busy "answer", test: true). */
export function onTestAnswering(fn: (e: TestAnsweringEvent) => void) {
  testListeners.add(fn);
  return () => {
    testListeners.delete(fn);
  };
}

export type DeviceSnapshot = {
  id: string;
  code: string;
  online: boolean;
  busy: string;
  syncEndedAt: number;
  answerEndedAt: number;
};

/** What the app knows about one device right now (null: never heard from it). */
export function deviceSnapshot(deviceId: string): DeviceSnapshot | null {
  const d = devs.get(deviceId);
  if (!d) return null;
  return { id: deviceId, code: d.code, online: d.online, busy: d.busy, syncEndedAt: d.syncEndedAt, answerEndedAt: d.answerEndedAt };
}

/** Every device heard from in this app run. */
export function allDeviceSnapshots(): DeviceSnapshot[] {
  return [...devs.keys()].map((id) => deviceSnapshot(id)!);
}

function emit(e: PresenceEvent) {
  listeners.forEach((fn) => {
    try {
      fn(e);
    } catch (err) {
      console.warn("presence listener failed:", err);
    }
  });
}

async function loggedIn() {
  const { data } = await supabase.auth.getSession();
  return !!data.session;
}

// Only writes when the value really changes (the DB trigger logs each change)
async function writeStatus(deviceId: string, status: "connected" | "offline") {
  if (!(await loggedIn())) return;
  // Server-side function: only for free devices or this teacher's own
  // (migration 07); it also skips writes that change nothing
  const { error } = await supabase.rpc("set_device_status", { p_device: deviceId, p_status: status });
  if (error) console.warn("device status update failed:", error.message);
}

// Heard from a device. rejoined = it (re)connected its socket just now.
function heard(id: string, info: Info, rejoined: boolean, viaAlive: boolean) {
  const prev = devs.get(id);
  const now = Date.now();
  const busy = info.busy ?? "";
  const ended = prev?.busy && !busy ? prev.busy : ""; // which busy just ended
  const d: Dev = {
    online: true,
    everOnline: prev?.everOnline ?? false,
    sendsAlive: (prev?.sendsAlive ?? false) || viaAlive,
    lastSeen: now,
    busy,
    // The first message after an upload may be "alive" or the presence rejoin,
    // in either order, so remember WHEN the answer ended rather than a flag.
    // (Older firmware only says busy "answer"; anything else counts as that.)
    answerEndedAt: ended && ended !== "sync" ? now : prev?.answerEndedAt ?? 0,
    syncEndedAt: ended === "sync" ? now : prev?.syncEndedAt ?? 0,
    code: info.code ?? prev?.code ?? "",
    showing: info.showing ?? prev?.showing ?? "",
  };
  devs.set(id, d);

  const cameOnline = !prev?.online;
  if (cameOnline) writeStatus(id, "connected");

  // Tell the session screen when it came (back) online, or re-connected
  // (it may have lost its display) — not for every 3-second "alive"
  if (synced && (cameOnline || rejoined)) {
    emit({
      type: "online",
      deviceId: id,
      code: d.code,
      showing: d.showing,
      wasOffline: cameOnline && d.everOnline,
      afterAnswer: !busy && d.answerEndedAt > 0 && now - d.answerEndedAt < AFTER_ANSWER_MS,
      afterSync: !busy && d.syncEndedAt > 0 && now - d.syncEndedAt < AFTER_SYNC_MS,
    });
  }
  d.everOnline = true;
}

function markOffline(id: string, d: Dev) {
  d.online = false;
  writeStatus(id, "offline");
  emit({ type: "offline", deviceId: id, code: d.code });
}

function checkTimeouts() {
  const now = Date.now();
  devs.forEach((d, id) => {
    if (!d.online || !d.sendsAlive) return; // no "alive" support → presence leave decides
    if (now - d.lastSeen < (d.busy ? BUSY_TIMEOUT_MS : ALIVE_TIMEOUT_MS)) return;
    markOffline(id, d);
  });
}

// Grace before calling a non-"alive" device offline after it left
function d0Grace(id: string) {
  return devs.get(id)?.busy ? BUSY_TIMEOUT_MS : LEAVE_GRACE_MS;
}

// After the first sync: devices marked "connected" that aren't here are offline
async function reconcile(present: string[]) {
  if (!(await loggedIn())) return;
  const { data } = await supabase.from("devices").select("id").eq("status", "connected");
  for (const row of data ?? []) {
    if (!present.includes(row.id)) writeStatus(row.id, "offline");
  }
}

export function startDevicePresence() {
  if (started) return;
  started = true;

  const channel = supabase.channel("dots-presence");

  channel
    // The device (re)joined: show it right away (the server may still list an
    // old, dead connection of it for a while — "alive" timing decides offline)
    .on("presence", { event: "join" }, ({ key, newPresences }) => {
      const metas = newPresences as unknown as Info[];
      const meta = metas[metas.length - 1] ?? {};
      if (meta.busy) {
        // just its "going quiet" update (answer upload / telemetry): remember
        // it, no online event; a v8.0 answer starts the live timer
        const d = devs.get(key);
        if (d) d.busy = meta.busy;
        noteAnswering(key, meta);
        noteTestAnswering(key, meta);
        return;
      }
      heard(key, meta, true, false);
    })
    // Fallback for devices that don't send "alive": the server says it left
    .on("presence", { event: "leave" }, ({ key, currentPresences }) => {
      if ((currentPresences ?? []).length > 0) return; // another connection still there
      setTimeout(() => {
        const d = devs.get(key);
        if (!d || !d.online || d.sendsAlive) return; // "alive" timing handles these
        if ((channel.presenceState()[key] ?? []).length > 0) return; // came back
        markOffline(key, d);
      }, d0Grace(key));
    })
    .on("broadcast", { event: "alive" }, ({ payload }) => {
      const p = payload as Info & { id?: string };
      if (!p?.id) return;
      heard(p.id, p, false, true);
      noteAnswering(p.id, p);
      noteTestAnswering(p.id, p);
    })
    .on("presence", { event: "sync" }, () => {
      if (synced) return;
      synced = true;
      reconcile(Object.keys(channel.presenceState()));
    })
    .subscribe();

  setInterval(checkTimeouts, CHECK_EVERY_MS);
}

/**
 * Is the device away right now (offline, or busy with an answer upload or a
 * telemetry window)? A word sent now won't reach it. Unknown devices: false
 * (when one appears, the normal rejoin re-send covers it).
 */
export function deviceAway(deviceId: string): boolean {
  const d = devs.get(deviceId);
  if (!d) return false;
  return !d.online || !!d.busy;
}

/** Get told when a device comes back online or goes offline. Returns unsubscribe. */
export function onDevicePresence(fn: (e: PresenceEvent) => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}