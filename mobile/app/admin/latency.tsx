// mobile/app/admin/latency.tsx
// Admin → Latency (admin only; teachers never see it).
// Filters → get_latency_stats (n, mean, median, p90, min, max, SD per
// metric) with the LT targets, and the raw trials (migration 33) as a table
// and a CSV for Appendix E. Warm-up answers never get a timing row, so they
// are in none of this. Links to the clips and the test runner.

import { useCallback, useEffect, useRef, useState } from "react";
import { View, Text, Pressable, ScrollView, StyleSheet, Modal, FlatList, RefreshControl, Alert } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useFocusEffect, useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { colors as C, fonts, MIN_TOUCH } from "../../lib/theme";
import { BrailleLoader } from "../../components/BrailleLoader";
import { toCsv, shareCsv } from "../../lib/csv-share";
import { type DeviceRow, type LatencyFilters, fetchDevices, fetchRuns, fetchStats, fetchTrials } from "../../lib/latency-admin";
import { type RunGroup, groupRuns, runFilter } from "../../lib/latency-plan";
import {
  type StatRow, type Trial, METRICS, evaluateTargets, formatMs, sortStats, trialCsvRows, trialValue, TRIAL_CSV_HEADER,
} from "../../lib/latency-data";

type Period = "all" | "today" | "7d" | "30d";
type Kind = "test" | "real" | "all";
type TypeF = "all" | "dots" | "answer" | "full";
type Active = "any" | "1" | "2";

const SHOW_TRIALS = 100;

function periodFrom(p: Period): string | undefined {
  if (p === "all") return undefined;
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  if (p === "7d") d.setDate(d.getDate() - 6);
  if (p === "30d") d.setDate(d.getDate() - 29);
  return d.toISOString();
}

function runLabel(g: RunGroup) {
  const d = new Date(g.startedAt);
  const t = `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  return `${t} · ${g.testType ?? "?"} · ${g.deviceCodes.join(" + ")}`;
}

export default function Latency() {
  const router = useRouter();
  const [devices, setDevices] = useState<DeviceRow[]>([]);
  const [groups, setGroups] = useState<RunGroup[]>([]);
  const [period, setPeriod] = useState<Period>("all");
  const [kind, setKind] = useState<Kind>("test");
  const [typeF, setTypeF] = useState<TypeF>("all");
  const [active, setActive] = useState<Active>("any");
  const [device, setDevice] = useState<string | null>(null);
  const [run, setRun] = useState<RunGroup | null>(null);
  const [runPicker, setRunPicker] = useState(false);

  const [stats, setStats] = useState<StatRow[]>([]);
  const [trials, setTrials] = useState<Trial[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const filters: LatencyFilters = (() => {
    const f: LatencyFilters = {};
    if (run) Object.assign(f, runFilter(run));
    else {
      const from = periodFrom(period);
      if (from) f.from = from;
      if (kind !== "all") f.is_test = kind === "test";
    }
    if (typeF !== "all") f.test_type = typeF;
    if (active !== "any") f.active_devices = Number(active);
    if (device) f.device_id = device;
    return f;
  })();
  const key = JSON.stringify(filters);

  const loadMeta = useCallback(async () => {
    try {
      const [d, r] = await Promise.all([fetchDevices(), fetchRuns(200)]);
      setDevices(d);
      setGroups(groupRuns(r));
    } catch (e) {
      setError((e as Error).message ?? "Could not load");
    }
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const f = JSON.parse(key) as LatencyFilters;
      const [s, t] = await Promise.all([fetchStats(f), fetchTrials(f)]);
      setStats(sortStats(s));
      setTrials(t);
      setError("");
    } catch (e) {
      setError((e as Error).message ?? "Could not load");
    } finally {
      setLoading(false);
    }
  }, [key]);

  // a filter changed → load; back on this screen (e.g. after a run) → reload
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    void load();
  }, [load]);
  const firstFocus = useRef(true);
  useFocusEffect(
    useCallback(() => {
      void loadMeta();
      if (firstFocus.current) firstFocus.current = false;
      else void loadRef.current();
    }, [loadMeta])
  );

  const targets = evaluateTargets(stats);

  async function exportCsv() {
    if (!trials.length) {
      Alert.alert("Nothing to export", "No trials match these filters.");
      return;
    }
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
    await shareCsv(`latency-trials-${stamp}.csv`, toCsv(TRIAL_CSV_HEADER, trialCsvRows(trials)), "Latency trials (CSV)");
  }

  const statusStyle = (st: string) =>
    st === "pass" ? { fg: C.green, bg: C.greenBg, icon: "checkmark-circle" as const }
      : st === "fail" ? { fg: C.red, bg: C.redBg, icon: "close-circle" as const }
        : { fg: C.muted, bg: C.white, icon: "remove-circle-outline" as const };

  return (
    <SafeAreaView style={s.safe} edges={["top"]}>
      <View style={s.header}>
        <Pressable onPress={() => router.back()} style={s.backBtn} accessibilityRole="button" accessibilityLabel="Back">
          <Ionicons name="chevron-back" size={24} color={C.navy} />
        </Pressable>
        <View style={{ flex: 1 }}>
          <Text style={s.title}>Latency</Text>
          <Text style={s.subtitle}>Admin only · LT-01 to LT-08</Text>
        </View>
      </View>
      <View style={s.navRow}>
        <NavBtn icon="musical-notes-outline" label="Clips" onPress={() => router.push("/admin/latency-clips" as any)} />
        <NavBtn icon="play-circle-outline" label="Run a test" onPress={() => router.push("/admin/latency-run" as any)} />
        <NavBtn icon="share-outline" label="CSV" onPress={exportCsv} />
      </View>

      <ScrollView
        contentContainerStyle={s.body}
        refreshControl={<RefreshControl refreshing={false} onRefresh={() => { void loadMeta(); void load(); }} />}
      >
        {/* ── filters ── */}
        <Pressable onPress={() => setRunPicker(true)} style={({ pressed }) => [s.runBtn, pressed && { opacity: 0.8 }]} accessibilityRole="button">
          <Ionicons name="flask-outline" size={18} color={C.navy} />
          <Text style={s.runText} numberOfLines={1}>{run ? runLabel(run) : "All runs and sessions"}</Text>
          {run ? (
            <Pressable onPress={() => setRun(null)} hitSlop={12} accessibilityRole="button" accessibilityLabel="Clear the run filter">
              <Ionicons name="close-circle" size={20} color={C.muted} />
            </Pressable>
          ) : <Ionicons name="chevron-down" size={18} color={C.muted} />}
        </Pressable>
        {!run && (
          <>
            <ChipRow label="Period" value={period} onChange={setPeriod}
              options={[["all", "All time"], ["today", "Today"], ["7d", "7 days"], ["30d", "30 days"]]} />
            <ChipRow label="Sessions" value={kind} onChange={setKind}
              options={[["test", "Test"], ["real", "Real classes"], ["all", "Both"]]} />
          </>
        )}
        <ChipRow label="Test type" value={typeF} onChange={setTypeF}
          options={[["all", "All"], ["dots", "Dots"], ["answer", "Answer"], ["full", "Full"]]} />
        <ChipRow label="Active devices" value={active} onChange={setActive}
          options={[["any", "Any"], ["1", "1"], ["2", "2"]]} />
        <ChipRow label="Device" value={device ?? ""} onChange={(v) => setDevice(v || null)}
          options={[["", "All"], ...devices.map((d) => [d.id, d.device_code] as [string, string])]} />

        {!!error && <Text style={[s.muted, { color: C.red }]}>{error}</Text>}
        {loading ? (
          <View style={{ paddingVertical: 32 }}><BrailleLoader /></View>
        ) : (
          <>
            {/* ── LT targets ── */}
            <Text style={s.section}>Targets</Text>
            <View style={s.targets}>
              {targets.map((t) => {
                const st = statusStyle(t.status);
                return (
                  <View key={t.id} style={[s.target, { backgroundColor: st.bg, borderColor: st.fg }]}
                    accessible accessibilityLabel={`${t.label}: ${t.status === "no_data" ? "no data" : `${formatMs(t.value)}, ${t.status}`}. Target ${t.rule}`}>
                    <View style={s.targetTop}>
                      <Ionicons name={st.icon} size={18} color={st.fg} />
                      <Text style={[s.targetLabel, { color: st.fg }]}>{t.label}</Text>
                    </View>
                    <Text style={[s.targetValue, { color: st.fg }]}>{t.status === "no_data" ? "–" : formatMs(t.value)}</Text>
                    <Text style={s.targetRule}>{t.rule}</Text>
                    <Text style={s.targetRule}>n = {t.n}{t.metric ? (t.corrected ? " · clock-corrected" : " · raw clocks") : ""}</Text>
                  </View>
                );
              })}
            </View>

            {/* ── stats ── */}
            <Text style={s.section}>Per metric</Text>
            {stats.length === 0 ? (
              <Text style={s.muted}>No timing data for these filters.</Text>
            ) : (
              <ScrollView horizontal showsHorizontalScrollIndicator>
                <View>
                  <View style={[s.tr, s.th]}>
                    <Text style={[s.td, s.tdName, s.thText]}>Metric</Text>
                    {["n", "median", "p90", "mean", "min", "max", "SD"].map((h) => <Text key={h} style={[s.td, s.thText]}>{h}</Text>)}
                  </View>
                  {stats.map((r) => (
                    <View key={r.metric} style={s.tr}>
                      <View style={s.tdName}>
                        <Text style={s.metricLabel}>{METRICS[r.metric]?.label ?? r.metric}</Text>
                        <Text style={s.metricFormula}>{METRICS[r.metric]?.formula ?? ""}</Text>
                      </View>
                      <Text style={s.td}>{r.n}</Text>
                      {[r.median, r.p90, r.mean, r.min, r.max, r.sd].map((v, i) => <Text key={i} style={s.td}>{formatMs(v)}</Text>)}
                    </View>
                  ))}
                </View>
              </ScrollView>
            )}

            {/* ── raw trials ── */}
            <Text style={s.section}>Trials ({trials.length})</Text>
            {trials.length > SHOW_TRIALS && <Text style={s.muted}>Showing the newest {SHOW_TRIALS}. The CSV has all {trials.length}, with every time C1–C4 and T1–T11.</Text>}
            {trials.length > 0 && (
              <ScrollView horizontal showsHorizontalScrollIndicator>
                <View>
                  <View style={[s.tr, s.th]}>
                    {["#", "Device", "Type", "Word", "Result", "Word→dots", "Answer→verdict", "Devices"].map((h) => <Text key={h} style={[s.td, s.thText]}>{h}</Text>)}
                  </View>
                  {trials.slice(-SHOW_TRIALS).reverse().map((tr, i) => {
                    const wd = trialValue(tr, "word_to_dots_corrected_ms") ?? trialValue(tr, "word_to_dots_ms");
                    const av = tr.ans ? (tr.ans.answer_to_verdict_app_corrected_ms ?? tr.ans.answer_to_verdict_app_ms) : null;
                    return (
                      <View key={`${tr.session_id}-${tr.trial_no}-${i}`} style={s.tr}>
                        <Text style={s.td}>{tr.trial_no}</Text>
                        <Text style={s.td}>{String(trialValue(tr, "device_code") ?? "–")}</Text>
                        <Text style={s.td}>{String(trialValue(tr, "latency_test_type") ?? (trialValue(tr, "is_test") ? "test" : "real"))}</Text>
                        <Text style={s.td}>{String(trialValue(tr, "word") ?? "–")}</Text>
                        <Text style={s.td}>{tr.kind === "word" ? "–" : String(tr.ans?.result ?? "none")}</Text>
                        <Text style={s.td}>{formatMs(wd == null ? null : Number(wd))}</Text>
                        <Text style={s.td}>{formatMs(av == null ? null : Number(av))}</Text>
                        <Text style={s.td}>{String(trialValue(tr, "active_devices") ?? "–")}</Text>
                      </View>
                    );
                  })}
                </View>
              </ScrollView>
            )}
            <Text style={s.muted}>
              Times are clock-corrected where a clock sync exists. Device times arrive with the device&apos;s telemetry, so a run&apos;s
              word-to-dots figures can fill in a minute after it ends. Warm-up answers are never stored.
            </Text>
          </>
        )}
      </ScrollView>

      <Modal visible={runPicker} transparent animationType="fade" onRequestClose={() => setRunPicker(false)} statusBarTranslucent navigationBarTranslucent>
        <View style={s.backdrop}>
          <View style={s.sheet}>
            <Text style={s.sheetTitle}>Pick a test run</Text>
            <FlatList
              data={groups}
              keyExtractor={(g) => g.key}
              style={{ maxHeight: 420 }}
              ListEmptyComponent={<Text style={s.muted}>No test runs yet.</Text>}
              renderItem={({ item: g }) => {
                const words = g.sessions.reduce((n, x) => n + (x.word_trials ?? 0), 0);
                const answers = g.sessions.reduce((n, x) => n + (x.answer_trials ?? 0), 0);
                const results = g.sessions.reduce((n, x) => n + (x.answer_results ?? 0), 0);
                const mins = g.sessions.map((x) => x.active_devices_min).filter((v) => v != null) as number[];
                const maxs = g.sessions.map((x) => x.active_devices_max).filter((v) => v != null) as number[];
                const act = mins.length ? `${Math.min(...mins)}–${Math.max(...maxs)}` : "?";
                return (
                  <Pressable onPress={() => { setRun(g); setRunPicker(false); }} style={({ pressed }) => [s.runRow, pressed && { opacity: 0.7 }]} accessibilityRole="button">
                    <Text style={s.runRowTitle}>{runLabel(g)}</Text>
                    <Text style={s.mono}>
                      {words} words · {answers} answers ({results} with a result) · active devices {act}{g.endedAt ? "" : " · OPEN"}
                    </Text>
                  </Pressable>
                );
              }}
            />
            <Pressable onPress={() => setRunPicker(false)} style={s.sheetClose} accessibilityRole="button">
              <Text style={s.navText}>Close</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

function NavBtn({ icon, label, onPress }: { icon: keyof typeof Ionicons.glyphMap; label: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [s.navBtn, pressed && { opacity: 0.7 }]} accessibilityRole="button" accessibilityLabel={label}>
      <Ionicons name={icon} size={18} color={C.navy} />
      <Text style={s.navText}>{label}</Text>
    </Pressable>
  );
}

function ChipRow<T extends string>({ label, value, onChange, options }: { label: string; value: T; onChange: (v: T) => void; options: [T, string][] }) {
  return (
    <View style={{ gap: 6 }}>
      <Text style={s.filterLabel}>{label}</Text>
      <View style={s.chips}>
        {options.map(([v, l]) => (
          <Pressable
            key={v || "all"}
            onPress={() => onChange(v)}
            style={({ pressed }) => [s.chip, value === v && s.chipOn, pressed && { opacity: 0.8 }]}
            accessibilityRole="button"
            accessibilityState={{ selected: value === v }}
            accessibilityLabel={`${label}: ${l}`}
          >
            <Text style={[s.chipText, value === v && { color: C.white }]}>{l}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  safe: { flex: 1, backgroundColor: C.bg },
  header: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16, paddingTop: 12 },
  backBtn: { minWidth: MIN_TOUCH, minHeight: MIN_TOUCH, alignItems: "center", justifyContent: "center" },
  title: { fontFamily: fonts.heading, fontSize: 22, color: C.navy },
  subtitle: { fontFamily: fonts.mono, fontSize: 11, color: C.muted, marginTop: 2 },
  navRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, paddingHorizontal: 16, paddingVertical: 10 },
  navBtn: {
    flexDirection: "row", alignItems: "center", gap: 6, minHeight: 44, paddingHorizontal: 14, borderRadius: 100,
    backgroundColor: C.blueWash, borderWidth: 1.5, borderColor: "#C9DDF1", flexGrow: 1, justifyContent: "center",
  },
  navText: { fontFamily: fonts.headingSemi, fontSize: 14, color: C.navy },
  body: { paddingHorizontal: 16, paddingBottom: 48, gap: 10 },
  section: { fontFamily: fonts.heading, fontSize: 17, color: C.ink, marginTop: 10 },
  muted: { fontFamily: fonts.body, fontSize: 13, color: C.muted },
  mono: { fontFamily: fonts.mono, fontSize: 11, color: C.muted },
  filterLabel: { fontFamily: fonts.mono, fontSize: 11, color: C.muted, textTransform: "uppercase" },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: { minHeight: 38, justifyContent: "center", paddingHorizontal: 12, borderRadius: 100, borderWidth: 1.5, borderColor: C.border, backgroundColor: C.white },
  chipOn: { backgroundColor: C.navy, borderColor: C.navy },
  chipText: { fontFamily: fonts.headingSemi, fontSize: 13, color: C.ink },
  runBtn: {
    flexDirection: "row", alignItems: "center", gap: 8, minHeight: MIN_TOUCH, paddingHorizontal: 12,
    borderRadius: 12, borderWidth: 1.5, borderColor: C.border, backgroundColor: C.white,
  },
  runText: { flex: 1, fontFamily: fonts.headingSemi, fontSize: 15, color: C.ink },
  targets: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  target: { flexGrow: 1, flexBasis: 150, borderRadius: 12, borderWidth: 1.5, padding: 12, gap: 2 },
  targetTop: { flexDirection: "row", alignItems: "center", gap: 6 },
  targetLabel: { fontFamily: fonts.heading, fontSize: 14 },
  targetValue: { fontFamily: fonts.heading, fontSize: 24 },
  targetRule: { fontFamily: fonts.mono, fontSize: 11, color: C.ink },
  tr: { flexDirection: "row", alignItems: "center", borderBottomWidth: 1, borderBottomColor: C.border, backgroundColor: C.white },
  th: { backgroundColor: C.blueWash },
  thText: { fontFamily: fonts.heading, color: C.navy },
  td: { width: 86, paddingVertical: 8, paddingHorizontal: 6, fontFamily: fonts.mono, fontSize: 12, color: C.ink },
  tdName: { width: 190, paddingVertical: 6, paddingHorizontal: 8 },
  metricLabel: { fontFamily: fonts.headingSemi, fontSize: 13, color: C.ink },
  metricFormula: { fontFamily: fonts.mono, fontSize: 10, color: C.muted },
  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.4)", justifyContent: "center", padding: 20 },
  sheet: { backgroundColor: C.white, borderRadius: 16, padding: 16, gap: 10 },
  sheetTitle: { fontFamily: fonts.heading, fontSize: 20, color: C.navy },
  runRow: { paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: C.border, minHeight: MIN_TOUCH, gap: 2 },
  runRowTitle: { fontFamily: fonts.headingSemi, fontSize: 15, color: C.ink },
  sheetClose: { minHeight: MIN_TOUCH, alignItems: "center", justifyContent: "center" },
});
