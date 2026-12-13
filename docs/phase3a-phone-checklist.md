# Phase 3a phone checklist: live answer timer

For the person testing the preview APK. You need both devices on firmware v8.0, the app signed in as a teacher, and a running session with both learners. If you have a device on v7.9, keep it for step 7.

Write down pass or fail for each step. If something fails, write down what you saw and the time.

## 1. Settings

1. Dashboard → tap your initials → **Show answer timer** is **on**.
2. Turn it off, open the running session, press ANSWER on a device: no timer appears on any card. The answer is graded as usual.
3. Turn it back on.

## 2. Timer on the right card

1. Send a word. On device A, hold ANSWER, say the word, let go.
2. As soon as ANSWER is pressed, **only learner A's card** (STUDENTS strip) shows **Answering** with a time counting up in tenths of a second. Learner B's card shows nothing.
3. When the result sound plays, the card shows the result and a final time, for example **Correct / 4.8 s**. The time stops.
4. Do the same on device B: only B's card shows a timer. A's final time stays until the next word.
5. Send the next word: the final times go away.

## 3. Result kinds

1. Say a wrong word: **Wrong / x.x s**.
2. Say something unclear: **Review / x.x s** (if the grader isn't sure).
3. Press ANSWER on both devices at about the same time: each card has its own timer, and each stops at its own result.

## 4. "No result"

1. Hold ANSWER, then switch on airplane mode on the **phone** right after the device's "got it" beep (or switch off the Wi-Fi router for a moment).
2. After 40 seconds the card shows **No result**.
3. Turn the phone's connection back on. If the result arrives later, it replaces "No result".

## 5. Safety net: a word sent while a device is away

1. On device A, hold ANSWER and speak for about 4 seconds. **While A is still uploading** (between letting go and the result sound), send a **new** word from the app.
2. Device B shows the new word at once. Device A shows it **after** its result sound, by itself, within a few seconds. Expected toast: "DOTS-000X is back online · Re-sent …".
3. Repeat with a **correct** answer on A, but **don't** send a new word. A's dots drop after the result and **stay down**. The app must not raise them again.

## 6. Clock and timing data (SQL, after the session)

Run in the Supabase SQL editor. Replace `SESSION_ID` with the session's id.

```sql
-- Phone clock syncs: 3 rows when the session screen opened (and 3 more every 30 min)
select created_at, round(offset_ms::numeric) as offset_ms, round(rtt_ms::numeric) as rtt_ms
from device_clock_syncs where source = 'phone' and session_id = 'SESSION_ID' order by created_at;

-- Every word and clear has app_sent_at (C1)
select created_at, command_type, payload->>'chunk' as chunk, app_sent_at, device_received_at, displayed_at
from device_commands where session_id = 'SESSION_ID' order by created_at desc limit 20;

-- Every press has app_press_seen_at (T3) and app_result_seen_at (T10)
select created_at, result, press_at, app_press_seen_at, result_saved_at, app_result_seen_at, device_result_at
from answer_timings where session_id = 'SESSION_ID' order by created_at desc limit 20;
```

**Pass:** at least 3 phone clock rows; `app_sent_at` filled on every command sent from this APK; `app_press_seen_at` and `app_result_seen_at` filled on every press (they can take up to a minute to appear after the answer).

## 7. v7.9 device (if you have one)

1. Press ANSWER on the v7.9 device: it grades exactly as before. **No timer** appears on its card.
2. Words, clears and re-sends after a power cut work as before.

## What to send back

- Pass or fail for each step, with the times shown in steps 2 and 3.
- The results of the three SQL queries (a screenshot is fine).
