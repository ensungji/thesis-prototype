// mobile/app/(teacher)/analytics.tsx
// Class performance overview — real data from Supabase word_attempts.
// Below it: response speed per session and student (firmware v8.0,
// get_latency_summary; components/SpeedBySession.tsx).

import React, { useState, useEffect, useCallback } from "react";
import {
  View, Text, Pressable, ScrollView, StyleSheet,
  ActivityIndicator, RefreshControl,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter, useFocusEffect } from "expo-router";
import { supabase } from "../../lib/supabase";
import { colors as C, fonts } from "../../lib/theme";
import { BrailleCell } from "../../components/BrailleCell";
import { BrailleLoader } from "../../components/BrailleLoader";
import { ReportExportBar } from "../../components/ReportExportBar";
import { Toast } from "../../components/Toast";
import { SpeedBySession } from "../../components/SpeedBySession";
import { type ReportPeriod, PERIOD_LABEL, periodSince, fmtDateTime } from "../../lib/report-data";

// ── Types ─────────────────────────────────────────────────────────────────────

// Today = since midnight (Asia/Manila); This Week = rolling 7 days;
// This Month = rolling month; All Time. Same rules as the reports.
type Period = ReportPeriod;
const PERIODS: Period[] = ["today", "week", "month", "all"];

type StudentStat = {
  id: string;
  full_name: string;
  total: number;
  correct: number;
  avgResponseMs: number;
  streak: number;
};

type ClassSummary = {
  avgAccuracy: number;
  totalWords: number;
  avgResponseMs: number;
  topStreak: number;
  topStreakStudent: string;
};

// ── Helpers ───────────────────────────────────────────────────────────────────

function getInitials(name: string): string {
  return name.trim().split(" ").map(w => w[0]).join("").toUpperCase().slice(0, 2);
}

function formatTime(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`;
}

function periodFilter(period: Period): string | null {
  return periodSince(period)?.toISOString() ?? null;
}

function accuracyColors(pct: number) {
  if (pct >= 80) return { bar: C.green,  bg: C.greenBg,  text: C.green  };
  if (pct >= 60) return { bar: C.amber,  bg: C.brownBg,  text: C.brown  };
  return               { bar: C.red,    bg: C.redBg,    text: C.red    };
}

// ── Sub-components ────────────────────────────────────────────────────────────

function SummaryCard({ value, label, bg, color }: {
  value: string; label: string; bg: string; color: string;
}) {
  return (
    <View style={[styles.summaryCard, { backgroundColor: bg }]}>
      <Text style={[styles.summaryValue, { color }]}>{value}</Text>
      <Text style={styles.summaryLabel}>{label}</Text>
    </View>
  );
}

function StudentStatCard({ stat, onPress }: { stat: StudentStat; onPress: () => void }) {
  const accuracy = stat.total > 0 ? Math.round((stat.correct / stat.total) * 100) : 0;
  const ac = accuracyColors(accuracy);

  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [styles.statCard, pressed && { opacity: 0.85 }]}
      accessibilityRole="button"
    >
      {/* Top row */}
      <View style={styles.statCardTop}>
        <View style={styles.avatar}>
          <Text style={styles.avatarText}>{getInitials(stat.full_name)}</Text>
        </View>
        <View style={{ flex: 1 }}>
          <Text style={styles.studentName}>{stat.full_name}</Text>
          <Text style={styles.studentMeta}>
            {stat.correct}/{stat.total} correct
            {stat.avgResponseMs > 0 ? ` · ${formatTime(stat.avgResponseMs)} avg` : ""}
          </Text>
        </View>
        <View style={{ alignItems: "flex-end", gap: 4 }}>
          <View style={[styles.accuracyBadge, { backgroundColor: ac.bg }]}>
            <Text style={[styles.accuracyBadgeText, { color: ac.text }]}>{accuracy}%</Text>
          </View>
          {stat.streak > 0 && (
            <Text style={styles.streakText}>🔥 {stat.streak}</Text>
          )}
        </View>
      </View>

      {/* Accuracy bar */}
      <View style={styles.barTrack}>
        <View style={[styles.barFill, { width: `${accuracy}%` as any, backgroundColor: ac.bar }]} />
      </View>
    </Pressable>
  );
}

// ── Screen ────────────────────────────────────────────────────────────────────

export default function AnalyticsScreen() {
  const router = useRouter();

  const [period, setPeriod]           = useState<Period>("all");
  const [studentStats, setStudentStats] = useState<StudentStat[]>([]);
  const [summary, setSummary]         = useState<ClassSummary | null>(null);
  const [loading, setLoading]         = useState(true);
  const [refreshing, setRefreshing]   = useState(false);
  const [reportToast, setReportToast] = useState<{ message: string; detail: string } | null>(null);

  const loadAnalytics = useCallback(async () => {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return;

    // Per-student numbers, computed in the database (teacher_student_stats):
    // no 1,000-row cap, only the newest answer per student per word counts,
    // and answers still waiting for review are left out
    const { data: rows, error: statsError } = await supabase.rpc("teacher_student_stats", {
      p_since: periodFilter(period),
    });

    if (statsError) {
      // Offline / server problem: keep what's on screen
      console.warn("analytics load failed:", statsError.message);
      setLoading(false);
      setRefreshing(false);
      return;
    }

    type StatRow = {
      student_id: string; full_name: string; total: number;
      correct: number; avg_response_ms: number; streak: number;
    };
    const stats: StudentStat[] = ((rows ?? []) as StatRow[]).map(r => ({
      id: r.student_id,
      full_name: r.full_name,
      total: r.total,
      correct: r.correct,
      avgResponseMs: r.avg_response_ms,
      streak: r.streak,
    }));

    if (stats.length === 0) {
      setStudentStats([]);
      setSummary(null);
      setLoading(false);
      setRefreshing(false);
      return;
    }

    setStudentStats(stats);

    // Class summary. The average is over students WITH answers: a student who
    // hasn't answered yet has no accuracy, not 0 %.
    const totalWords   = stats.reduce((s, x) => s + x.total, 0);
    const withAnswers  = stats.filter(x => x.total > 0);
    const avgAccuracy  = withAnswers.length > 0
      ? Math.round(withAnswers.reduce((s, x) => s + (x.correct / x.total) * 100, 0) / withAnswers.length)
      : 0;
    const respondingStudents = stats.filter(x => x.avgResponseMs > 0);
    const avgResponseMs = respondingStudents.length > 0
      ? Math.round(respondingStudents.reduce((s, x) => s + x.avgResponseMs, 0) / respondingStudents.length)
      : 0;
    const topStreakStat = stats.reduce((best, x) => x.streak > best.streak ? x : best, stats[0]);

    setSummary({
      avgAccuracy,
      totalWords,
      avgResponseMs,
      topStreak: topStreakStat?.streak ?? 0,
      topStreakStudent: topStreakStat?.full_name.split(" ")[0] ?? "—",
    });

    setLoading(false);
    setRefreshing(false);
  }, [period]);

  useEffect(() => { loadAnalytics(); }, [loadAnalytics]);

  // ── Realtime: re-compute analytics whenever a new attempt comes in ───────────
  // FIX 1: Use Date.now() suffix — unique channel name per mount.
  // FIX 2: Use a stable ref for the callback so the realtime useEffect only
  // runs once on mount, not every time period changes (which would churn
  // through channel create/destroy on every filter switch).
  const loadAnalyticsRef = React.useRef(loadAnalytics);
  useEffect(() => { loadAnalyticsRef.current = loadAnalytics; });

  // Listen only while this screen is open (tabs keep it mounted during live
  // sessions), and wait for answers to settle: 20 answers = 1 reload, not 20.
  const focusedOnceRef = React.useRef(false);
  useFocusEffect(
    useCallback(() => {
      // Answers that came in while away: reload once on return
      if (focusedOnceRef.current) loadAnalyticsRef.current();
      focusedOnceRef.current = true;

      let t: ReturnType<typeof setTimeout> | null = null;
      const schedule = () => {
        if (t) clearTimeout(t);
        t = setTimeout(() => loadAnalyticsRef.current(), 1500);
      };
      const channel = supabase
        .channel(`analytics-realtime-${Date.now()}`)
        .on("postgres_changes", { event: "INSERT", schema: "public", table: "word_attempts" }, schedule)
        .subscribe();
      return () => {
        if (t) clearTimeout(t);
        supabase.removeChannel(channel);
      };
    }, [])
  );

  if (loading) {
    return (
      <SafeAreaView style={styles.safe} edges={["top"]}>
        <View style={styles.center}><BrailleLoader size={16} /></View>
      </SafeAreaView>
    );
  }

  const hasData = studentStats.some(s => s.total > 0);

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      {/* Header */}
      <View style={styles.header}>
        <Text style={styles.title}>Analytics</Text>
      </View>

      <ScrollView
        contentContainerStyle={styles.scroll}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => { setRefreshing(true); loadAnalytics(); }}
            tintColor={C.navy}
          />
        }
      >
        {/* Period filter */}
        <View style={styles.periodRow}>
          {PERIODS.map(p => (
            <Pressable
              key={p}
              onPress={() => { setPeriod(p); setLoading(true); }}
              style={[styles.periodChip, period === p && styles.periodChipActive]}
              accessibilityRole="button"
              accessibilityState={{ selected: period === p }}
            >
              <Text style={[styles.periodChipText, period === p && styles.periodChipTextActive]}>
                {PERIOD_LABEL[p]}
              </Text>
            </Pressable>
          ))}
        </View>
        <Text style={styles.rangeText}>
          {period === "all"
            ? "All answers so far"
            : `${fmtDateTime(periodSince(period))} to now (Asia/Manila)`}
        </Text>

        {/* Report for the selected period: every answer and try, PDF or CSV */}
        <ReportExportBar
          label={`REPORT · ${PERIOD_LABEL[period].toUpperCase()}`}
          scope={{ kind: "period", period }}
          onError={(message, detail) => setReportToast({ message, detail })}
        />

        {!hasData ? (
          /* Empty state */
          <View style={styles.empty}>
            <BrailleCell pattern={[]} size={18} emptyColor={C.border} />
            <Text style={styles.emptyTitle}>No data yet</Text>
            <Text style={styles.emptyBody}>
              Complete a session with students to start seeing accuracy rates and response times here.
            </Text>
          </View>
        ) : (
          <>
            {/* Class summary */}
            <Text style={styles.sectionLabel}>CLASS OVERVIEW</Text>
            <View style={styles.summaryRow}>
              <SummaryCard
                value={`${summary?.avgAccuracy ?? 0}%`}
                label="Class Accuracy"
                bg={(summary?.avgAccuracy ?? 0) >= 80 ? C.greenBg : (summary?.avgAccuracy ?? 0) >= 60 ? C.brownBg : C.redBg}
                color={(summary?.avgAccuracy ?? 0) >= 80 ? C.green : (summary?.avgAccuracy ?? 0) >= 60 ? C.brown : C.red}
              />
              <SummaryCard
                value={String(summary?.totalWords ?? 0)}
                label="Total Words"
                bg={C.blueWash}
                color={C.navy}
              />
            </View>
            <View style={styles.summaryRow}>
              <SummaryCard
                value={summary?.avgResponseMs ? formatTime(summary.avgResponseMs) : "—"}
                label="Avg Response"
                bg={C.brownBg}
                color={C.brown}
              />
              <SummaryCard
                value={summary?.topStreak ? `🔥 ${summary.topStreak}` : "—"}
                label={`Top Streak${summary?.topStreakStudent ? ` · ${summary.topStreakStudent}` : ""}`}
                bg={summary?.topStreak ? C.greenBg : C.bg}
                color={summary?.topStreak ? C.green : C.muted}
              />
            </View>

            {/* Student breakdown */}
            <Text style={styles.sectionLabel}>STUDENT PERFORMANCE</Text>
            <View style={styles.statList}>
              {studentStats.map(stat => (
                <StudentStatCard
                  key={stat.id}
                  stat={stat}
                  onPress={() => router.push(`/(teacher)/students/${stat.id}` as any)}
                />
              ))}
            </View>

            {/* Answer timing per session and student (firmware v8.0, get_latency_summary) */}
            <SpeedBySession period={period} />
          </>
        )}
      </ScrollView>
      <Toast
        message={reportToast?.message ?? ""}
        detail={reportToast?.detail}
        visible={!!reportToast}
        variant="warning"
        duration={6000}
        onDismiss={() => setReportToast(null)}
      />
    </SafeAreaView>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  safe:   { flex: 1, backgroundColor: C.bg },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },

  header: {
    paddingHorizontal: 20, paddingVertical: 16,
    backgroundColor: C.white, borderBottomWidth: 1.5, borderBottomColor: C.border,
  },
  title: { fontFamily: fonts.heading, fontSize: 24, color: C.navy },

  scroll: { padding: 16, gap: 14, paddingBottom: 40 },

  // Period filter
  periodRow:            { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  rangeText:            { fontFamily: fonts.body, fontSize: 12, color: C.muted, marginTop: -6 },
  periodChip:           { paddingHorizontal: 14, paddingVertical: 8, minHeight: 36, justifyContent: "center", borderRadius: 100, borderWidth: 1.5, borderColor: C.border, backgroundColor: C.white },
  periodChipActive:     { backgroundColor: C.navy, borderColor: C.navy },
  periodChipText:       { fontFamily: fonts.heading, fontSize: 12, color: C.muted },
  periodChipTextActive: { color: C.white },

  sectionLabel: { fontFamily: fonts.mono, fontSize: 11, color: C.brown, letterSpacing: 1, marginTop: 4 },

  // Summary cards
  summaryRow:    { flexDirection: "row", gap: 10 },
  summaryCard:   { flex: 1, borderRadius: 14, padding: 14, alignItems: "center", gap: 4 },
  summaryValue:  { fontFamily: fonts.heading, fontSize: 22, lineHeight: 26 },
  summaryLabel:  { fontFamily: fonts.body, fontSize: 10, color: C.ink, textAlign: "center" },

  // Student stat cards
  statList:          { gap: 12 },
  statCard:          { backgroundColor: C.white, borderRadius: 14, padding: 16, borderWidth: 1.5, borderColor: C.border, gap: 12 },
  statCardTop:       { flexDirection: "row", alignItems: "center", gap: 12 },
  avatar:            { width: 44, height: 44, borderRadius: 22, backgroundColor: C.navy, alignItems: "center", justifyContent: "center" },
  avatarText:        { fontFamily: fonts.heading, fontSize: 16, color: C.white },
  studentName:       { fontFamily: fonts.heading, fontSize: 15, color: C.navy },
  studentMeta:       { fontFamily: fonts.body, fontSize: 12, color: C.muted, marginTop: 2 },
  accuracyBadge:     { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 100 },
  accuracyBadgeText: { fontFamily: fonts.heading, fontSize: 13 },
  streakText:        { fontFamily: fonts.mono, fontSize: 11, color: C.green },
  barTrack:          { height: 6, backgroundColor: C.border, borderRadius: 100, overflow: "hidden" },
  barFill:           { height: 6, borderRadius: 100 },

  // Empty state
  empty:      { alignItems: "center", justifyContent: "center", padding: 40, marginTop: 40, gap: 12 },
  emptyTitle: { fontFamily: fonts.heading, fontSize: 18, color: C.navy },
  emptyBody:  { fontFamily: fonts.body, fontSize: 14, color: C.ink, textAlign: "center", lineHeight: 22 },
});