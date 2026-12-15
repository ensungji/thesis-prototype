// mobile/app/admin/latency-run.tsx
// Admin → Latency → Run a test (Latency Test Mode, admin only).
// Pick the device(s) (firmware v8.0, online), the test type, the clips or
// words and the number of trials; the run itself is lib/latency-runner.ts.
// The run ALWAYS ends its test session(s): on finish, Abort, leaving this
// screen, or the app going to the background. If the app is killed, the
// admin home ends it next time (lib/latency-admin.ts endOrphanRuns).

import { useCallback, useEffect, useRef, useState } from "react";
import { View, Text, Pressable, ScrollView, StyleSheet, TextInput, Alert, AppState } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useFocusEffect, useNavigation, useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { supabase } from "../../lib/supabase";
import { colors as C, fonts, MIN_TOUCH } from "../../lib/theme";
import { newId } from "../../lib/outbox";
import { logEvent } from "../../lib/logger";
import { isOnline } from "../../lib/network";
import { isValidWord, wordToChunks } from "../../lib/braille";
import { markTimingSeen } from "../../lib/timing-seen";
import { runSync } from "../../lib/use-phone-clock-sync";
import { allDeviceSnapshots, deviceSnapshot, onTestAnswering } from "../../lib/device-presence";
import {
  type Clip, type DeviceRow, listClips, fetchDevices, fetchRuns, createTestSession, endTestSession, clipSignedUrl, activeRunSessions,
} from "../../lib/latency-admin";
import {
  type TestType, type TwoDeviceMode, type RunRow, buildSchedule, isSyncPoint, clampTrials, cooldownLeftMs, warmupPressId,
  DEFAULT_TRIALS, MAX_TRIALS, DWELL_MS, GAP_MS, RESULT_TIMEOUT_MS, REJOIN_TIMEOUT_MS, READY_TIMEOUT_MS, SYNC_WAIT_MS, MAX_LOST_IN_A_ROW,
} from "../../lib/latency-plan";
import { type Progress, type RunItem, type RunPlan, type RunSummary, type RunnerDeps, runLatencyTest } from "../../lib/latency-runner";

const TYPES: { key: TestType; label: string; hint: string }[] = [
  { key: "dots", label: "Dots", hint: "Word up, wait, clear (LT-02 / LT-03)" },
  { key: "answer", label: "Answer", hint: "Word up, test answer, verdict (LT-04 / LT-05)" },
  { key: "full", label: "Full loop", hint: "Word, dots, answer, verdict (LT-06)" },
];
const MAX_CLIPS = 3;

const PHASE_LABEL: Record<Progress["phase"], string> = {
  starting: "Starting",
  clock: "Clock sync",
  warmup: "Warm-up (not counted)",
  trial: "Trial",
  checkpoint: "Telemetry checkpoint",
  ending: "Ending",
  done: "Finished",
  aborted: "Stopped",
  error: "Stopped by an error",
};

function useTick(ms: number) {
  const [, set] = useState(0);
  useEffect(() => {
    const t = setInterval(() => set((n) => n + 1), ms);
    return () => clearInterval(t);
  }, [ms]);
}

export default function LatencyRun() {
  const router = useRouter();
  const navigation = useNavigation();
  useTick(1000); // presence + cooldowns change on their own

  const [devices, setDevices] = useState<DeviceRow[]>([]);
  const [clips, setClips] = useState<Clip[]>([]);
  const [runs, setRuns] = useState<RunRow[]>([]);
  const [loadError, setLoadError] = useState("");

  const [type, setType] = useState<TestType>("dots");
  const [picked, setPicked] = useState<string[]>([]); // device ids, at most 2
  const [mode, setMode] = useState<TwoDeviceMode>("alternating");
  const [clipNames, setClipNames] = useState<string[]>([]);
  const [wordsText, setWordsText] = useState("");
  const [trialsText, setTrialsText] = useState(String(DEFAULT_TRIALS));

  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [summary, setSummary] = useState<RunSummary | null>(null);
  const abortRef = useRef({ aborted: false });
  const runningRef = useRef(false);

  const load = useCallback(async () => {
    try {
      const [d, c, r] = await Promise.all([fetchDevices(), listClips(), fetchRuns(100)]);
      setDevices(d);
      setClips(c);
      setRuns(r);
      setLoadError("");
    } catch (e) {
      setLoadError((e as Error).message ?? "Could not load");
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      if (!runningRef.current) void load();
    }, [load])
  );

  // ── stop the run whenever it would be left behind ──
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => {
      if (s !== "active" && runningRef.current && !abortRef.current.aborted) {
        abortRef.current.aborted = true;
        logEvent("warn", "latency_run_aborted", "Latency test stopped: the app went to the background", {});
      }
    });
    return () => {
      sub.remove();
      abortRef.current.aborted = true; // leaving the screen ends the run
    };
  }, []);

  useEffect(() => {
    return navigation.addListener("beforeRemove", (e) => {
      if (!runningRef.current) return;
      e.preventDefault();
      Alert.alert("Stop the test?", "The dots are cleared and the test session ends.", [
        { text: "Keep running", style: "cancel" },
        { text: "Stop", style: "destructive", onPress: () => { abortRef.current.aborted = true; } },
      ]);
    });
  }, [navigation]);

  // ── what the form allows ──
  const online = allDeviceSnapshots().filter((s) => s.online);
  const onlineIds = new Set(online.map((s) => s.id));
  const now = Date.now();
  const trials = clampTrials(Number(trialsText));
  const pickedClips = clipNames.map((n) => clips.find((c) => c.name === n)).filter(Boolean) as Clip[];

  const items: RunItem[] = (() => {
    if (type === "dots") {
      const ws = wordsText.split(/[\s,;]+/).map((w) => w.trim().toUpperCase()).filter(Boolean);
      return [...new Set(ws)].map((w) => {
        const ch = wordToChunks(w);
        return { word: w, chunk: ch[0] ?? "", totalChunks: ch.length };
      });
    }
    return pickedClips.map((c) => {
      const ch = wordToChunks(c.word);
      return { word: c.word, chunk: ch[0] ?? "", totalChunks: ch.length, clipId: c.clipId, clipName: c.name };
    });
  })();

  const problems: string[] = [];
  if (picked.length === 0) problems.push("Pick one or two devices.");
  for (const id of picked) {
    const d = devices.find((x) => x.id === id);
    const code = d?.device_code ?? "A device";
    if (!onlineIds.has(id)) problems.push(`${code} is offline.`);
    if (d && !d.v8) problems.push(`${code} isn't on firmware v8.0 (no clock sync seen).`);
    const cool = cooldownLeftMs(runs, id, now);
    if (cool > 0) problems.push(`${code} is cooling down: ${Math.ceil(cool / 1000)} s left.`);
  }
  // active_devices is counted on the device from presence: only the chosen
  // device(s) may be online, or a one-device run is recorded as two
  const others = online.filter((s) => !picked.includes(s.id) && /^DOTS/i.test(s.code));
  if (picked.length > 0 && others.length > 0) {
    problems.push(`Switch off ${others.map((s) => s.code).join(", ")} first: only the device${picked.length > 1 ? "s" : ""} in the test may be online, so active_devices is ${picked.length}.`);
  }
  if (items.length === 0) problems.push(type === "dots" ? "Type at least one word (or tap clips)." : "Pick at least one clip.");
  const bad = items.filter((it) => !isValidWord(it.word)).map((it) => it.word);
  if (bad.length) problems.push(`Not a braille word: ${bad.join(", ")}.`);
  const stepsPreview = picked.length ? buildSchedule(type, picked, trials, Math.max(1, items.length), mode) : [];

  function toggleDevice(id: string) {
    setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : p.length >= 2 ? [p[1], id] : [...p, id]));
  }
  function toggleClip(c: Clip) {
    setClipNames((p) => (p.includes(c.name) ? p.filter((x) => x !== c.name) : p.length >= MAX_CLIPS ? p : [...p, c.name]));
    if (type === "dots") {
      setWordsText((t) => {
        const ws = t.split(/[\s,;]+/).filter(Boolean).map((w) => w.toUpperCase());
        return ws.includes(c.word) ? ws.filter((w) => w !== c.word).join(", ") : [...ws, c.word].join(", ");
      });
    }
  }

  function confirmStart() {
    const codes = picked.map((id) => devices.find((d) => d.id === id)?.device_code ?? id);
    const per = picked.length === 2 && type !== "dots" && mode === "alternating" ? " per device" : "";
    Alert.alert(
      "Start the latency test?",
      `${TYPES.find((t) => t.key === type)!.label} · ${codes.join(" + ")} · ${trials} trials${per}.\n\n` +
        "Each device is paired to TEST01 until the test ends, then given back to its learner. Keep this screen open.",
      [{ text: "Cancel", style: "cancel" }, { text: "Start", onPress: () => void start(codes) }]
    );
  }

  async function start(codes: string[]) {
    const steps = buildSchedule(type, picked, trials, items.length, mode);
    const plan: RunPlan = {
      testType: type,
      devices: picked.map((id, i) => ({ id, code: codes[i] })),
      items,
      steps,
      syncAfter: steps.map((_, i) => isSyncPoint(steps, i)),
      timing: {
        dwellMs: DWELL_MS[type],
        gapMs: GAP_MS,
        resultTimeoutMs: RESULT_TIMEOUT_MS,
        rejoinTimeoutMs: REJOIN_TIMEOUT_MS,
        readyTimeoutMs: READY_TIMEOUT_MS,
        syncWaitMs: SYNC_WAIT_MS,
        maxLostInARow: MAX_LOST_IN_A_ROW,
      },
    };

    // results seen by the phone: Realtime first, a query as the fallback
    const results = new Map<string, { result: string; seenAt: number }>();
    const watched = new Set<string>();
    const channels: ReturnType<typeof supabase.channel>[] = [];
    const sessionIds: string[] = [];
    const note = (press: string, result: unknown) => {
      if (!press || !watched.has(press) || results.has(press) || !result) return;
      results.set(press, { result: String(result), seenAt: Date.now() });
    };
    const poll = setInterval(async () => {
      const waiting = [...watched].filter((p) => !results.has(p));
      if (!waiting.length) return;
      const { data } = await supabase.from("answer_timings").select("press_id, result").in("press_id", waiting).not("result", "is", null);
      for (const r of (data ?? []) as { press_id: string; result: string }[]) note(r.press_id, r.result);
    }, 3000);
    const offPress = onTestAnswering((e) => {
      if (watched.has(e.pressId)) deps.markSeen(e.pressId, "press", e.receivedAt); // T3
    });

    const deps: RunnerDeps = {
      now: () => Date.now(),
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      createSession: async (deviceId) => {
        try {
          const s = await createTestSession(deviceId, type, items.map((it) => it.word));
          sessionIds.push(s.sessionId);
          const ch = supabase
            .channel(`latency-run-${s.sessionId}-${Date.now()}`)
            .on("postgres_changes", { event: "*", schema: "public", table: "answer_timings", filter: `session_id=eq.${s.sessionId}` },
              (p) => {
                const row = p.new as { press_id?: string; result?: string | null };
                note(row?.press_id ?? "", row?.result);
              })
            .subscribe();
          channels.push(ch);
          return s;
        } catch (e) {
          const sid = (e as { sessionId?: string }).sessionId;
          if (sid) await endTestSession(sid).catch(() => undefined);
          throw e;
        }
      },
      endSession: endTestSession,
      insertCommands: async (rows) => {
        const { error } = await supabase.from("device_commands").insert(rows);
        return error ? error.message : null;
      },
      signedUrl: clipSignedUrl,
      newPressId: () => newId(),
      warmupPressId: () => warmupPressId(newId().replace(/-/g, "")),
      watchPress: (p) => { watched.add(p); },
      resultFor: (p) => results.get(p) ?? null,
      markSeen: (p, kind, at) => {
        markTimingSeen(p, kind, at, {
          rpc: async (id, k, t) => supabase.rpc("mark_timing_seen", { p_press_id: id, p_kind: k, p_seen_at: t }),
          isOnline,
        });
      },
      deviceState: (id) => deviceSnapshot(id),
      syncClock: (sid) => runSync(sid),
      log: (level, event, message, extra) => logEvent(level, event, message, extra),
      onProgress: (p) => setProgress(p),
    };

    abortRef.current = { aborted: false };
    runningRef.current = true;
    setRunning(true);
    setSummary(null);
    logEvent("info", "latency_run_started", `Latency test started: ${type}, ${codes.join(" + ")}, ${trials} trials`, {
      meta: { test_type: type, devices: codes, trials, mode: picked.length === 2 && type !== "dots" ? mode : picked.length === 2 ? "parallel" : "single", words: items.map((i) => i.word) },
    });
    let res: RunSummary;
    try {
      res = await runLatencyTest(plan, deps, abortRef.current);
    } finally {
      clearInterval(poll);
      offPress();
      channels.forEach((c) => supabase.removeChannel(c));
      // a session that failed to end is no longer "in use": the admin home ends it
      sessionIds.forEach((sid) => activeRunSessions.delete(sid));
      runningRef.current = false;
      setRunning(false);
    }
    const lost = Object.values(res.lostByDevice).reduce((a, b) => a + b, 0);
    logEvent(res.status === "done" ? "info" : "warn", "latency_run_finished",
      `Latency test ${res.status}: ${type}, ${codes.join(" + ")}, ${res.results.length} trial result(s), ${lost} lost${res.status === "done" ? "" : ` (${res.message})`}`, {
        session_id: res.sessions[0] ?? null,
        meta: { status: res.status, message: res.message, sessions: res.sessions, lost_by_device: res.lostByDevice, notes: res.notes, test_type: type, mode },
      });
    setSummary(res);
    void load();
  }

  // ── running / finished ──
  if (running || summary) {
    const p = progress;
    const done = p?.step ?? 0;
    const total = p?.totalSteps ?? 1;
    const lostEntries = Object.entries(summary?.lostByDevice ?? p?.lostByDevice ?? {});
    const recent = (summary?.results ?? p?.results ?? []).slice(-8).reverse();
    return (
      <SafeAreaView style={s.safe} edges={["top", "bottom"]}>
        <View style={s.header}>
          <Text style={s.title}>Latency test</Text>
          <Text style={s.subtitle}>{p ? `${PHASE_LABEL[p.phase]} · ${p.deviceCodes.join(" + ")}` : "Starting"}</Text>
        </View>
        <ScrollView contentContainerStyle={s.body}>
          <View style={s.card}>
            <Text style={s.big} accessibilityLiveRegion="polite">
              {summary ? PHASE_LABEL[summary.status] : p?.phase === "trial" ? `Trial ${p.trialNo} · ${p.word}` : PHASE_LABEL[p?.phase ?? "starting"]}
            </Text>
            <View style={s.barTrack}>
              <View style={[s.barFill, { width: `${Math.min(100, (done / Math.max(1, total)) * 100)}%` }]} />
            </View>
            <Text style={s.muted}>{done} of {total} steps{p?.note ? ` · ${p.note}` : ""}</Text>
            {summary && <Text style={[s.body2, summary.status !== "done" && { color: C.red }]}>{summary.message}</Text>}
            {lostEntries.length > 0 && (
              <Text style={[s.body2, { color: C.brown }]}>Lost answers: {lostEntries.map(([k, v]) => `${k} ${v}`).join(", ")}</Text>
            )}
            {(summary?.notes ?? []).map((n) => <Text key={n} style={s.muted}>• {n}</Text>)}
          </View>

          {recent.length > 0 && (
            <View style={s.card}>
              <Text style={s.section}>Latest trials</Text>
              {recent.map((r) => (
                <View key={`${r.step}-${r.deviceCode}`} style={s.resultRow}>
                  <Text style={s.mono}>#{r.trialNo} {r.deviceCode}</Text>
                  <Text style={s.body2}>{r.word}</Text>
                  <Text style={[s.mono, { color: r.kind === "answer" && !r.result ? C.red : C.ink }]}>
                    {r.kind === "word" ? "sent" : r.result ? `${r.result} · ${(r.phoneMs! / 1000).toFixed(1)} s` : `lost: ${r.lost}`}
                  </Text>
                </View>
              ))}
              <Text style={s.muted}>Times here are phone-only checks. The real figures (with clock correction) are on the Latency screen once the devices have sent their telemetry.</Text>
            </View>
          )}

          {running ? (
            <Pressable
              style={({ pressed }) => [s.btn, s.btnDanger, pressed && { opacity: 0.8 }]}
              onPress={() => { abortRef.current.aborted = true; }}
              accessibilityRole="button"
              accessibilityLabel="Abort the test. Clears the dots and ends the test session"
            >
              <Ionicons name="stop-circle-outline" size={20} color={C.white} />
              <Text style={s.btnText}>Abort</Text>
            </Pressable>
          ) : (
            <View style={{ gap: 10 }}>
              <Pressable style={({ pressed }) => [s.btn, pressed && { opacity: 0.8 }]} onPress={() => router.back()} accessibilityRole="button">
                <Text style={s.btnText}>See the results</Text>
              </Pressable>
              <Pressable style={({ pressed }) => [s.btn, s.btnPlain, pressed && { opacity: 0.8 }]} onPress={() => { setSummary(null); setProgress(null); }} accessibilityRole="button">
                <Text style={[s.btnText, { color: C.navy }]}>Set up another run</Text>
              </Pressable>
            </View>
          )}
        </ScrollView>
      </SafeAreaView>
    );
  }

  // ── setup ──
  return (
    <SafeAreaView style={s.safe} edges={["top", "bottom"]}>
      <View style={[s.header, s.headerRow]}>
        <Pressable onPress={() => router.back()} style={s.backBtn} accessibilityRole="button" accessibilityLabel="Back">
          <Ionicons name="chevron-back" size={24} color={C.navy} />
        </Pressable>
        <View style={{ flex: 1 }}>
          <Text style={s.title}>Run a latency test</Text>
          <Text style={s.subtitle}>Admin only · test sessions with TEST01</Text>
        </View>
      </View>
      <ScrollView contentContainerStyle={s.body} keyboardShouldPersistTaps="handled">
        {!!loadError && <Text style={[s.body2, { color: C.red }]}>{loadError}</Text>}

        <Text style={s.section}>Test type</Text>
        <View style={s.chips}>
          {TYPES.map((t) => (
            <Chip key={t.key} label={t.label} active={type === t.key} onPress={() => setType(t.key)} />
          ))}
        </View>
        <Text style={s.muted}>{TYPES.find((t) => t.key === type)!.hint}</Text>

        <Text style={s.section}>Device(s)</Text>
        {devices.length === 0 && <Text style={s.muted}>No devices.</Text>}
        {devices.map((d) => {
          const on = onlineIds.has(d.id);
          const cool = cooldownLeftMs(runs, d.id, now);
          const ok = on && d.v8 && cool === 0;
          const sel = picked.includes(d.id);
          const status = !on ? "offline" : !d.v8 ? "not v8.0" : cool > 0 ? `cooling down ${Math.ceil(cool / 1000)} s` : "online · v8.0";
          return (
            <Pressable
              key={d.id}
              onPress={() => toggleDevice(d.id)}
              style={({ pressed }) => [s.option, sel && s.optionOn, pressed && { opacity: 0.8 }]}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: sel }}
              accessibilityLabel={`${d.device_code}, ${status}`}
            >
              <Ionicons name={sel ? "checkbox" : "square-outline"} size={22} color={sel ? C.navy : C.muted} />
              <Text style={s.optionText}>{d.device_code}</Text>
              <Text style={[s.mono, { color: ok ? C.green : C.muted }]}>{status}</Text>
            </Pressable>
          );
        })}

        {picked.length === 2 && type !== "dots" && (
          <>
            <Text style={s.section}>Two devices answer</Text>
            <View style={s.chips}>
              <Chip label="In turn (LT-05)" active={mode === "alternating"} onPress={() => setMode("alternating")} />
              <Chip label="At the same moment" active={mode === "simultaneous"} onPress={() => setMode("simultaneous")} />
            </View>
            <Text style={s.muted}>
              {mode === "alternating"
                ? "A, then B, never overlapping. Trials are per device."
                : "Both get the test answer at once (one trial = both answers). Lost answers are counted per device."}
            </Text>
          </>
        )}
        {picked.length === 2 && type === "dots" && <Text style={s.muted}>Both devices get each word at the same moment (LT-03).</Text>}

        <View style={s.rowBetween}>
          <Text style={s.section}>{type === "dots" ? "Words" : `Clips (up to ${MAX_CLIPS})`}</Text>
          <Pressable onPress={() => router.push("/admin/latency-clips" as any)} style={s.linkBtn} accessibilityRole="button">
            <Text style={s.link}>Manage clips</Text>
          </Pressable>
        </View>
        {clips.length === 0 && <Text style={s.muted}>No clips yet. Upload WAV clips in Manage clips.</Text>}
        <View style={s.chips}>
          {clips.map((c) => (
            <Chip key={c.name} label={`${c.word} · ${c.clipId.slice(-8)}`} active={clipNames.includes(c.name)} onPress={() => toggleClip(c)} />
          ))}
        </View>
        {type === "dots" && (
          <TextInput
            value={wordsText}
            onChangeText={setWordsText}
            placeholder="CAT, BOOK, APPLE"
            autoCapitalize="characters"
            style={s.input}
            accessibilityLabel="Words for the dots test, separated by commas"
          />
        )}

        <Text style={s.section}>Trials{picked.length === 2 && type !== "dots" && mode === "alternating" ? " per device" : ""}</Text>
        <TextInput
          value={trialsText}
          onChangeText={(t) => setTrialsText(t.replace(/[^0-9]/g, ""))}
          keyboardType="number-pad"
          style={[s.input, { width: 120 }]}
          accessibilityLabel={`Number of trials, 1 to ${MAX_TRIALS}`}
        />
        <Text style={s.muted}>
          {trials} trials (max {MAX_TRIALS}) · {stepsPreview.length} steps · 2 s gap, dots cleared after each, a telemetry check every 10.
          {type !== "dots" ? " One uncounted warm-up answer per clip first." : ""}
        </Text>

        {problems.length > 0 && (
          <View style={s.problemBox}>
            {problems.map((p) => <Text key={p} style={s.problemText}>• {p}</Text>)}
          </View>
        )}

        <Pressable
          disabled={problems.length > 0}
          onPress={confirmStart}
          style={({ pressed }) => [s.btn, problems.length > 0 && s.btnOff, pressed && { opacity: 0.8 }]}
          accessibilityRole="button"
          accessibilityState={{ disabled: problems.length > 0 }}
        >
          <Ionicons name="play" size={18} color={C.white} />
          <Text style={s.btnText}>Start</Text>
        </Pressable>
      </ScrollView>
    </SafeAreaView>
  );
}

function Chip({ label, active, onPress }: { label: string; active: boolean; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [s.chip, active && s.chipOn, pressed && { opacity: 0.8 }]}
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
    >
      <Text style={[s.chipText, active && { color: C.white }]}>{label}</Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  safe: { flex: 1, backgroundColor: C.bg },
  header: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 8 },
  headerRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  backBtn: { minWidth: MIN_TOUCH, minHeight: MIN_TOUCH, alignItems: "center", justifyContent: "center" },
  title: { fontFamily: fonts.heading, fontSize: 22, color: C.navy },
  subtitle: { fontFamily: fonts.mono, fontSize: 11, color: C.muted, marginTop: 2 },
  body: { padding: 16, paddingBottom: 48, gap: 8 },
  section: { fontFamily: fonts.heading, fontSize: 16, color: C.ink, marginTop: 12 },
  muted: { fontFamily: fonts.body, fontSize: 13, color: C.muted },
  body2: { fontFamily: fonts.body, fontSize: 15, color: C.ink },
  mono: { fontFamily: fonts.mono, fontSize: 12, color: C.ink },
  big: { fontFamily: fonts.heading, fontSize: 24, color: C.navy },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: {
    minHeight: 40, justifyContent: "center", paddingHorizontal: 14, borderRadius: 100,
    borderWidth: 1.5, borderColor: C.border, backgroundColor: C.white,
  },
  chipOn: { backgroundColor: C.navy, borderColor: C.navy },
  chipText: { fontFamily: fonts.headingSemi, fontSize: 14, color: C.ink },
  option: {
    flexDirection: "row", alignItems: "center", gap: 10, minHeight: MIN_TOUCH, paddingHorizontal: 12,
    borderRadius: 12, borderWidth: 1.5, borderColor: C.border, backgroundColor: C.white,
  },
  optionOn: { borderColor: C.navy, backgroundColor: C.blueWash },
  optionText: { flex: 1, fontFamily: fonts.headingSemi, fontSize: 16, color: C.ink },
  rowBetween: { flexDirection: "row", alignItems: "flex-end", justifyContent: "space-between" },
  linkBtn: { minHeight: MIN_TOUCH, justifyContent: "flex-end", paddingBottom: 2 },
  link: { fontFamily: fonts.headingSemi, fontSize: 14, color: C.navyLight, textDecorationLine: "underline" },
  input: {
    minHeight: MIN_TOUCH, borderWidth: 1.5, borderColor: C.border, borderRadius: 12, backgroundColor: C.white,
    paddingHorizontal: 12, fontFamily: fonts.body, fontSize: 16, color: C.ink,
  },
  problemBox: { backgroundColor: C.brownBg, borderRadius: 12, padding: 12, gap: 4, marginTop: 8 },
  problemText: { fontFamily: fonts.body, fontSize: 14, color: C.brown },
  btn: {
    flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, minHeight: 52,
    borderRadius: 14, backgroundColor: C.navy, marginTop: 12,
  },
  btnOff: { backgroundColor: C.muted },
  btnDanger: { backgroundColor: C.red },
  btnPlain: { backgroundColor: C.white, borderWidth: 1.5, borderColor: C.border, marginTop: 0 },
  btnText: { fontFamily: fonts.heading, fontSize: 16, color: C.white },
  card: { backgroundColor: C.white, borderRadius: 16, padding: 16, gap: 8, borderWidth: 1, borderColor: C.border },
  barTrack: { height: 10, borderRadius: 5, backgroundColor: C.blueWash, overflow: "hidden" },
  barFill: { height: 10, backgroundColor: C.navy },
  resultRow: { flexDirection: "row", justifyContent: "space-between", gap: 8, paddingVertical: 4, borderBottomWidth: 1, borderBottomColor: C.border },
});
