// mobile/components/AnswerTimerChip.tsx
// The live answer timer on a learner's card: "Answering / 2.4 s" while the
// learner answers, then "Correct / 4.8 s" (or Wrong, Review, Not graded), or
// "No result" after 40 s. It ticks on its own (10× a second, only while
// running), so the session screen doesn't re-render for it.

import { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { colors as C, fonts } from "../lib/theme";
import { NO_RESULT_MS, timerLines, timerState, type AnswerTimer } from "../lib/answer-timer";

const TICK_MS = 100;

export function AnswerTimerChip({ timer }: { timer: AnswerTimer }) {
  const [now, setNow] = useState(() => Date.now());
  const running = !timer.result;

  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const t = setInterval(() => {
      const n = Date.now();
      setNow(n);
      // past 40 s it shows "No result" until a result comes: stop ticking
      if (n - timer.startAt >= NO_RESULT_MS) clearInterval(t);
    }, TICK_MS);
    return () => clearInterval(t);
  }, [running, timer.startAt, timer.pressId]);

  const state = timerState(timer, now);
  const lines = timerLines(state);
  const tone =
    state.kind === "running"
      ? styles.running
      : state.kind === "no_result"
      ? styles.noResult
      : state.result === "correct"
      ? styles.correct
      : state.result === "wrong"
      ? styles.wrong
      : styles.neutral;

  return (
    <View
      style={[styles.chip, tone]}
      accessible
      accessibilityLabel={lines.spoken}
      // the result is announced once; the running count isn't read out 10× a second
      accessibilityLiveRegion={state.kind === "running" ? "none" : "polite"}
    >
      <Text style={styles.status} numberOfLines={1}>
        {lines.status}
      </Text>
      {!!lines.time && (
        <Text style={styles.time} numberOfLines={1}>
          {lines.time}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  chip: {
    alignSelf: "stretch",
    alignItems: "center",
    borderRadius: 8,
    paddingVertical: 2,
    paddingHorizontal: 2,
    borderWidth: 1,
  },
  status: { fontFamily: fonts.mono, fontSize: 9, fontWeight: "700" },
  time: { fontFamily: fonts.mono, fontSize: 11, fontWeight: "700" },
  running: { backgroundColor: C.brownBg, borderColor: C.amber },
  correct: { backgroundColor: C.greenBg, borderColor: C.green },
  wrong: { backgroundColor: C.redBg, borderColor: C.red },
  neutral: { backgroundColor: C.blueWash, borderColor: C.navy },
  noResult: { backgroundColor: C.bg, borderColor: C.border },
});
