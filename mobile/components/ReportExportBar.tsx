// mobile/components/ReportExportBar.tsx
// "Export PDF" + "Export CSV" for the three reports (lib/report-data.ts +
// lib/pdf-report.ts). Shows a spinner while the report is made. If it fails
// (offline, server error, old app build without PDF support) it calls onError
// so the screen shows its toast (Toast is positioned on the screen, so it
// can't live inside a ScrollView).
//
//   scope = { kind: "student", studentId }   students/[id].tsx (with period chips)
//           { kind: "session", sessionId }   finished session + Review screen
//           { kind: "period", period }       Analytics tab (period from its chips)
//
// Under the buttons: "Timing data still arriving (X of Y answers)" while a
// session in scope just finished or its devices' times aren't all in yet
// (lib/timing-arrival.ts). Only a note: export always stays enabled.

import { useCallback, useEffect, useState } from "react";
import { View, Text, Pressable, StyleSheet, ActivityIndicator } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { colors as C, fonts, MIN_TOUCH } from "../lib/theme";
import {
  type Report,
  type ReportPeriod,
  PERIOD_LABEL,
  loadPeriodReport,
  loadSessionReport,
  loadStudentReport,
  reportErrorMessage,
} from "../lib/report-data";
import { shareReportCsv, shareReportPdf } from "../lib/pdf-report";
import { supabase } from "../lib/supabase";
import {
  type Arrival, type ArrivalRow, type ArrivalSession, ARRIVAL_WINDOW_MS, stillArriving, timingArrival,
} from "../lib/timing-arrival";

export type ReportScope =
  | { kind: "student"; studentId: string }
  | { kind: "session"; sessionId: string }
  | { kind: "period"; period: ReportPeriod };

const PERIODS: ReportPeriod[] = ["today", "week", "month", "all"];
const RECHECK_MS = 15000;

/** Is timing for this scope still on its way? null = no note (or couldn't check: never blocks). */
async function checkArrival(scope: ReportScope): Promise<Arrival | null> {
  type S = ArrivalSession & { id: string };
  let sessions: S[];
  if (scope.kind === "session") {
    const { data, error } = await supabase.from("sessions").select("id, status, finished_at, is_test").eq("id", scope.sessionId).maybeSingle();
    if (error || !data || (data as { is_test?: boolean }).is_test) return null;
    sessions = [data as S];
  } else {
    // The teacher's sessions that may still get timing: running, or finished in the last 30 minutes
    const since = new Date(Date.now() - ARRIVAL_WINDOW_MS).toISOString();
    const { data, error } = await supabase
      .from("sessions")
      .select("id, status, finished_at")
      .eq("is_test", false)
      .or(`status.in.(in_progress,paused),finished_at.gte."${since}"`);
    if (error) return null;
    sessions = (data ?? []) as S[];
    if (scope.kind === "student" && sessions.length) {
      const { data: ss } = await supabase
        .from("session_students").select("session_id").eq("student_id", scope.studentId).in("session_id", sessions.map((x) => x.id));
      const mine = new Set(((ss ?? []) as { session_id: string }[]).map((r) => r.session_id));
      sessions = sessions.filter((x) => mine.has(x.id));
    }
  }
  const now = Date.now();
  sessions = sessions.filter((x) => stillArriving(x, now));
  if (!sessions.length) return null;
  let q = supabase
    .from("answer_timings")
    .select("press_at, release_at, device_result_at")
    .in("session_id", sessions.map((x) => x.id))
    .not("result", "is", null);
  if (scope.kind === "student") q = q.eq("student_id", scope.studentId);
  const { data: rows, error } = await q;
  if (error) return null;
  const a = timingArrival(sessions, (rows ?? []) as ArrivalRow[], Date.now());
  return a.show ? a : null;
}

type Props = {
  scope: ReportScope;
  /** Optional heading above the buttons. */
  label?: string;
  /** Show a toast: e.g. ("Couldn't make the PDF", "You're offline…"). */
  onError: (message: string, detail: string) => void;
};

export function ReportExportBar({ scope, label, onError }: Props) {
  const [busy, setBusy] = useState<"pdf" | "csv" | null>(null);
  const [studentPeriod, setStudentPeriod] = useState<ReportPeriod>("all");
  const [arrival, setArrival] = useState<Arrival | null>(null);
  const [checking, setChecking] = useState(false);
  const scopeKey = JSON.stringify(scope);

  const recheck = useCallback(async () => {
    setChecking(true);
    try {
      setArrival(await checkArrival(JSON.parse(scopeKey) as ReportScope));
    } catch {
      setArrival(null); // a check that fails never shows (or blocks) anything
    } finally {
      setChecking(false);
    }
  }, [scopeKey]);

  useEffect(() => {
    void recheck();
  }, [recheck]);
  // While the note shows, look again now and then: it goes away by itself
  useEffect(() => {
    if (!arrival) return;
    const t = setInterval(() => void recheck(), RECHECK_MS);
    return () => clearInterval(t);
  }, [arrival, recheck]);

  async function load(): Promise<Report> {
    if (scope.kind === "student") return loadStudentReport(scope.studentId, studentPeriod);
    if (scope.kind === "session") return loadSessionReport(scope.sessionId);
    return loadPeriodReport(scope.period);
  }

  async function run(kind: "pdf" | "csv") {
    if (busy) return;
    setBusy(kind);
    try {
      const report = await load();
      if (kind === "pdf") await shareReportPdf(report);
      else await shareReportCsv(report);
    } catch (e) {
      onError(kind === "pdf" ? "Couldn't make the PDF" : "Couldn't make the CSV", reportErrorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  const Btn = ({ kind, icon, text }: { kind: "pdf" | "csv"; icon: keyof typeof Ionicons.glyphMap; text: string }) => {
    const mine = busy === kind;
    const disabled = !!busy;
    return (
      <Pressable
        onPress={() => run(kind)}
        disabled={disabled}
        style={({ pressed }) => [
          styles.btn,
          kind === "pdf" ? styles.btnPrimary : styles.btnSecondary,
          disabled && !mine && { opacity: 0.45 },
          pressed && { opacity: 0.8 },
        ]}
        accessibilityRole="button"
        accessibilityLabel={`${text}${scope.kind === "student" ? `, ${PERIOD_LABEL[studentPeriod]}` : ""}`}
        accessibilityState={{ disabled, busy: mine }}
      >
        {mine ? (
          <ActivityIndicator size="small" color={kind === "pdf" ? C.white : C.navy} />
        ) : (
          <Ionicons name={icon} size={18} color={kind === "pdf" ? C.white : C.navy} />
        )}
        <Text style={[styles.btnText, kind === "pdf" ? { color: C.white } : { color: C.navy }]} numberOfLines={1}>
          {mine ? "Preparing…" : text}
        </Text>
      </Pressable>
    );
  };

  return (
    <View style={styles.wrap}>
      {!!label && <Text style={styles.label}>{label}</Text>}
      {scope.kind === "student" && (
        <View style={styles.chips}>
          {PERIODS.map((p) => (
            <Pressable
              key={p}
              onPress={() => setStudentPeriod(p)}
              disabled={!!busy}
              style={[styles.chip, studentPeriod === p && styles.chipActive]}
              accessibilityRole="button"
              accessibilityState={{ selected: studentPeriod === p }}
            >
              <Text style={[styles.chipText, studentPeriod === p && styles.chipTextActive]}>{PERIOD_LABEL[p]}</Text>
            </Pressable>
          ))}
        </View>
      )}
      <View style={styles.row}>
        <Btn kind="pdf" icon="document-text-outline" text="Export PDF" />
        <Btn kind="csv" icon="grid-outline" text="Export CSV" />
      </View>
      {busy && (
        <Text style={styles.hint}>Loading every answer and try. Large periods can take a little while.</Text>
      )}
      {arrival && (
        <View style={styles.note} accessibilityLiveRegion="polite">
          <Ionicons name="time-outline" size={16} color={C.brown} />
          <Text style={styles.noteText}>{arrival.text}</Text>
          <Pressable
            onPress={() => void recheck()}
            disabled={checking}
            style={({ pressed }) => [styles.noteBtn, pressed && { opacity: 0.7 }]}
            accessibilityRole="button"
            accessibilityLabel="Refresh the timing data check"
            accessibilityState={{ busy: checking }}
          >
            {checking ? <ActivityIndicator size="small" color={C.brown} /> : <Text style={styles.noteBtnText}>Refresh</Text>}
          </Pressable>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 8 },
  label: { fontFamily: fonts.mono, fontSize: 11, color: C.brown, letterSpacing: 1 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    minHeight: 36,
    justifyContent: "center",
    borderRadius: 100,
    borderWidth: 1.5,
    borderColor: C.border,
    backgroundColor: C.white,
  },
  chipActive: { backgroundColor: C.navy, borderColor: C.navy },
  chipText: { fontFamily: fonts.heading, fontSize: 12, color: C.muted },
  chipTextActive: { color: C.white },
  row: { flexDirection: "row", gap: 10 },
  btn: {
    flex: 1,
    minHeight: MIN_TOUCH,
    borderRadius: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingHorizontal: 12,
  },
  btnPrimary: { backgroundColor: C.navy },
  btnSecondary: { backgroundColor: C.white, borderWidth: 1.5, borderColor: C.navy },
  btnText: { fontFamily: fonts.heading, fontSize: 14 },
  hint: { fontFamily: fonts.body, fontSize: 12, color: C.muted },
  note: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: C.brownBg,
    borderRadius: 10,
    paddingLeft: 10,
  },
  noteText: { flex: 1, fontFamily: fonts.body, fontSize: 12, color: C.brown, paddingVertical: 8 },
  noteBtn: { minHeight: MIN_TOUCH, minWidth: MIN_TOUCH, paddingHorizontal: 12, alignItems: "center", justifyContent: "center" },
  noteBtnText: { fontFamily: fonts.heading, fontSize: 13, color: C.brown, textDecorationLine: "underline" },
});
