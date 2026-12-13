// mobile/lib/use-phone-clock-sync.ts
// Measures the phone's clock offset (lib/phone-clock.ts) while a session
// screen is open: once when it opens, then every 30 minutes. Each sample is
// stored with record_phone_clock_sync (migration 30), for the latency views'
// cross-clock correction; the best one feeds the live answer timer.
// Silent: skipped offline, failures ignored, never blocks the screen.

import { useFocusEffect } from "expo-router";
import { useCallback } from "react";
import { supabase } from "./supabase";
import { isOnline } from "./network";
import { CLOCK_SYNC_EVERY_MS, syncPhoneClock } from "./phone-clock";

/** One sync now (also used by the admin's latency test runner). */
export async function runSync(sessionId: string) {
  if (!isOnline()) return;
  await syncPhoneClock({
    serverTime: async () => {
      const { data, error } = await supabase.rpc("server_time");
      if (error || !data) return null;
      const d = data as { t1?: number | string; t2?: number | string };
      return { t1: Number(d.t1), t2: Number(d.t2) };
    },
    record: async (s) => {
      const { error } = await supabase.rpc("record_phone_clock_sync", {
        p_t0: Math.round(s.t0),
        p_t1: Math.round(s.t1),
        p_t2: Math.round(s.t2),
        p_t3: Math.round(s.t3),
        p_session: sessionId,
      });
      if (error) console.warn("phone clock sync not stored:", error.message);
    },
  });
}

/** active: the session isn't finished (no point measuring for a past session). */
export function usePhoneClockSync(sessionId: string | undefined, active: boolean) {
  useFocusEffect(
    useCallback(() => {
      if (!sessionId || !active) return;
      void runSync(sessionId);
      const timer = setInterval(() => void runSync(sessionId), CLOCK_SYNC_EVERY_MS);
      return () => clearInterval(timer);
    }, [sessionId, active])
  );
}
