// mobile/components/SpeedBySession.tsx
// Analytics tab → RESPONSE SPEED (firmware v8.0 devices): the period's
// sessions, newest first. Tap one to see get_latency_summary: the session
// and each student (median / p90 answer → verdict and press → feedback,
// median Groq, average NEXT / BACK per word; word → dots for the session
// only). Loaded per session when opened. "—" where there's no timing (older
// firmware). Latency test sessions are never listed.

import { useCallback, useEffect, useState } from "react";
import { View, Text, Pressable, StyleSheet, ActivityIndicator } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { supabase } from "../lib/supabase";
import { colors as C, fonts, MIN_TOUCH } from "../lib/theme";
import { type ReportPeriod, periodSince, fmtDateTime } from "../lib/report-data";
import { type LatencySummary, type SpeedRow, avg, fmtMs, hasLatency, summaryRows } from "../lib/latency-report";

type SessionRow = { id: string; name: string | null; started_at: string | null; created_at: string | null };
type Loaded = { loading: boolean; error?: string; summary?: LatencySummary | null };

const PAGE = 20;

export function SpeedBySession({ period }: { period: ReportPeriod }) {
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const [limit, setLimit] = useState(PAGE);
  const [more, setMore] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<Record<string, Loaded>>({});

  const load = useCallback(async () => {
    const since = periodSince(period);
    let q = supabase
      .from("sessions")
      .select("id, name, started_at, created_at")
      .eq("is_test", false)
      .not("started_at", "is", null)
      .order("started_at", { ascending: false })
      .limit(limit + 1);
    if (since) q = q.gte("started_at", since.toISOString());
    const [{ data }, { data: st }] = await Promise.all([q, supabase.from("students").select("id, full_name")]);
    const rows = (data ?? []) as SessionRow[];
    setMore(rows.length > limit);
    setSessions(rows.slice(0, limit));
    setNames(Object.fromEntries(((st ?? []) as { id: string; full_name: string }[]).map((s) => [s.id, s.full_name])));
  }, [period, limit]);

  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    setLimit(PAGE);
    setOpen(null);
  }, [period]);

  async function toggle(id: string) {
    if (open === id) {
      setOpen(null);
      return;
    }
    setOpen(id);
    if (loaded[id]?.summary !== undefined && !loaded[id]?.error) return;
    setLoaded((m) => ({ ...m, [id]: { loading: true } }));
    const { data, error } = await supabase.rpc("get_latency_summary", { p_session: id });
    setLoaded((m) => ({ ...m, [id]: error ? { loading: false, error: error.message } : { loading: false, summary: (data ?? null) as LatencySummary | null } }));
  }

  return (
    <View style={{ gap: 8 }}>
      <Text style={styles.sectionLabel}>RESPONSE SPEED (V8.0 DEVICES)</Text>
      <Text style={styles.hint}>
        Per session: median / 90th percentile. Answer → verdict = release of ANSWER to the result in your app. Press → feedback =
        press to the device&apos;s result sound. Older devices show —.
      </Text>
      {sessions.length === 0 && <Text style={styles.hint}>No sessions in this period.</Text>}
      {sessions.map((s) => {
        const isOpen = open === s.id;
        const l = loaded[s.id];
        return (
          <View key={s.id} style={styles.card}>
            <Pressable
              onPress={() => void toggle(s.id)}
              style={({ pressed }) => [styles.cardHead, pressed && { opacity: 0.8 }]}
              accessibilityRole="button"
              accessibilityState={{ expanded: isOpen }}
              accessibilityLabel={`${s.name ?? "Session"}, ${fmtDateTime(s.started_at ?? s.created_at)}`}
              accessibilityHint={isOpen ? "Hides the response speed" : "Shows the response speed"}
            >
              <View style={{ flex: 1 }}>
                <Text style={styles.name} numberOfLines={1}>{s.name?.trim() || "(no name)"}</Text>
                <Text style={styles.meta}>{fmtDateTime(s.started_at ?? s.created_at)}</Text>
              </View>
              <Ionicons name={isOpen ? "chevron-up" : "chevron-down"} size={18} color={C.muted} />
            </Pressable>
            {isOpen && (
              <View style={styles.body}>
                {!l || l.loading ? (
                  <ActivityIndicator color={C.navy} />
                ) : l.error ? (
                  <Text style={[styles.meta, { color: C.red }]}>Couldn&apos;t load: {l.error}</Text>
                ) : !hasLatency(l.summary) ? (
                  <Text style={styles.meta}>No timing in this session (devices before firmware v8.0, or not arrived yet).</Text>
                ) : (
                  (() => {
                    const r = summaryRows(l.summary);
                    return (
                      <>
                        <Speed title="Whole session" row={r.session} withDots />
                        {r.students
                          .map((st) => ({ st, name: names[st.studentId] ?? "(student removed)" }))
                          .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
                          .map(({ st, name }) => <Speed key={st.studentId} title={name} row={st} />)}
                      </>
                    );
                  })()
                )}
              </View>
            )}
          </View>
        );
      })}
      {more && (
        <Pressable onPress={() => setLimit((n) => n + PAGE)} style={styles.moreBtn} accessibilityRole="button">
          <Text style={styles.moreText}>Show more sessions</Text>
        </Pressable>
      )}
    </View>
  );
}

function Speed({ title, row, withDots = false }: { title: string; row: SpeedRow; withDots?: boolean }) {
  const mp = (m: number | null, p: number | null) => `${fmtMs(m)} / ${fmtMs(p)}`;
  const lines: [string, string][] = [
    ["Answer → verdict", mp(row.verdictMedian, row.verdictP90)],
    ["Press → feedback", mp(row.feedbackMedian, row.feedbackP90)],
    ["Groq (median)", fmtMs(row.groqMedian)],
    ...(withDots ? ([["Word → dots (median)", fmtMs(row.wordToDotsMedian)]] as [string, string][]) : []),
    ["NEXT / BACK per word", `${avg(row.avgNext)} / ${avg(row.avgBack)}`],
  ];
  return (
    <View style={styles.speed} accessible accessibilityLabel={`${title}. ${lines.map(([k, v]) => `${k} ${v}`).join(". ")}`}>
      <Text style={styles.speedTitle}>
        {title}
        <Text style={styles.meta}>{`  ${row.answers} timed answer${row.answers === 1 ? "" : "s"}`}</Text>
      </Text>
      {lines.map(([k, v]) => (
        <View key={k} style={styles.line}>
          <Text style={styles.lineKey}>{k}</Text>
          <Text style={styles.lineVal}>{v}</Text>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  sectionLabel: { fontFamily: fonts.mono, fontSize: 11, color: C.brown, letterSpacing: 1, marginTop: 4 },
  hint: { fontFamily: fonts.body, fontSize: 12, color: C.muted },
  card: { backgroundColor: C.white, borderRadius: 14, borderWidth: 1.5, borderColor: C.border, overflow: "hidden" },
  cardHead: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: MIN_TOUCH, paddingHorizontal: 14, paddingVertical: 10 },
  name: { fontFamily: fonts.heading, fontSize: 15, color: C.navy },
  meta: { fontFamily: fonts.body, fontSize: 12, color: C.muted },
  body: { paddingHorizontal: 14, paddingBottom: 14, gap: 10 },
  speed: { gap: 4, paddingTop: 10, borderTopWidth: 1, borderTopColor: C.border },
  speedTitle: { fontFamily: fonts.heading, fontSize: 14, color: C.ink },
  line: { flexDirection: "row", justifyContent: "space-between", gap: 8 },
  lineKey: { fontFamily: fonts.body, fontSize: 13, color: C.ink },
  lineVal: { fontFamily: fonts.mono, fontSize: 13, color: C.ink },
  moreBtn: { minHeight: MIN_TOUCH, alignItems: "center", justifyContent: "center" },
  moreText: { fontFamily: fonts.headingSemi, fontSize: 14, color: C.navyLight, textDecorationLine: "underline" },
});
