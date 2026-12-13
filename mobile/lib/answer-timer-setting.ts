// mobile/lib/answer-timer-setting.ts
// "Show answer timer" (dashboard → profile sheet): on by default, saved on
// this phone. It only hides the timer on the learner cards; the press and
// result times (T3 / T10) are still recorded.

import { useEffect, useState } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";

const KEY = "show_answer_timer";

let value = true;
let loaded = false;
const listeners = new Set<(v: boolean) => void>();

async function load() {
  if (loaded) return;
  loaded = true;
  try {
    const raw = await AsyncStorage.getItem(KEY);
    if (raw === "0") {
      value = false;
      listeners.forEach((fn) => fn(value));
    }
  } catch {
    // keep the default (on)
  }
}

export function setShowAnswerTimer(next: boolean) {
  value = next;
  listeners.forEach((fn) => fn(value));
  AsyncStorage.setItem(KEY, next ? "1" : "0").catch(() => {});
}

/** [on, set]: every screen using it updates together. */
export function useShowAnswerTimer(): [boolean, (v: boolean) => void] {
  const [on, setOn] = useState(value);
  useEffect(() => {
    listeners.add(setOn);
    void load().then(() => setOn(value));
    return () => {
      listeners.delete(setOn);
    };
  }, []);
  return [on, setShowAnswerTimer];
}
