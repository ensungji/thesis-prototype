# Phase 3a phone checklist: live answer timer

(Phase 3b, admin latency tools, is further down.)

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

---

# Phase 3b phone checklist: admin latency tools

Same APK, build from `feature/phase3b-latency-admin` (it adds expo-document-picker, so a new build is needed). Sign in as the **admin**. Teachers must never see any of this.

Before you start:
- Both devices on firmware v8.0.
- Record 3 clips of test words of different lengths, e.g. CAT, BOOK, APPLE. Each clip must be 16 kHz, mono, 16-bit PCM WAV and 1–2 s long. Audacity: Project Rate 16000, Tracks → Mix → Mono, Export → WAV "Signed 16-bit PCM".
- No teacher session running on either device.

## B1. Admin home

1. The header shows **Activities**, **Logs** and **Latency**.
2. Sign in as a teacher: no Latency button anywhere.

**Pass:** only the admin sees Latency.

## B2. Clips

1. Latency → **Clips** → **Upload** and pick `cat.wav`. The word box shows CAT. Tap **Upload**.
2. The clip appears as `cat_xxxxxxxx.wav`.
3. Try a stereo or 44.1 kHz file, and one longer than 5 s.
4. Upload the other two clips.

**Pass:** the bad files are refused with the reason (e.g. "2 channels (needs mono)", "the limit is 5 s"). The 3 good clips are listed.

## B3. Run checks (the Start button stays disabled until they're fixed)

1. Run a test → pick DOTS-0001 while DOTS-0002 is **on**. You see "Switch off DOTS-0002 first".
2. A device that's offline shows "offline".
3. Right after a run, the same device shows "cooling down … s" for 2 minutes.

**Pass:** each problem is listed and Start stays disabled.

## B4. Dots, one device (LT-02)

1. Switch DOTS-0002 off. Run a test → **Dots**, DOTS-0001, words CAT, BOOK, APPLE, **12** trials → Start.
2. Watch it:
   - "Clock sync" (up to ~45 s);
   - then word up about 3 s, cleared, gap;
   - after trial 10, a "Telemetry checkpoint" pause until the device is back.
3. It ends with "Finished".

**Pass:** the dots are down at the end and DOTS-0001 is paired back to its learner. The teacher sees the learner's device again.

## B5. Answer, one device (LT-04), and Abort

1. Run a test → **Answer**, DOTS-0001, clips CAT and BOOK, **5** trials.
2. Two "Warm-up (not counted)" steps come first, one per clip.
3. Each trial:
   - the word goes up;
   - the device plays the clip as an answer;
   - "Latest trials" shows `correct · 4.x s`;
   - the dots clear.
4. Start another run (after the cooldown) and tap **Abort** mid-run.

**Pass:** 5 results with no "lost" entries. After Abort, the dots clear within a few seconds, the screen says "Stopped by the admin", and the device is given back.

## B6. Two devices

1. Both devices on. **Dots**, both devices, 5 trials: each word goes up on both at the same moment (LT-03).
2. **Answer**, both devices, "In turn (LT-05)", 3 trials: DOTS-0001, then DOTS-0002, then DOTS-0001, and so on. That's 6 answers in total.
3. **Answer**, both devices, "At the same moment", 3 trials: both devices answer together. Any lost answer is listed per device ("Lost answers: DOTS-0002 1").

**Pass:** 2-device runs complete. Any lost answers are counted per device.

## B7. App closed mid-run

1. Start a dots run. After a few trials, close the app from the recent-apps list.
2. Open the app again (admin home).

**Pass:** a "Latency test ended" toast appears, the dots are cleared, and the device is paired back to its learner.

## B8. Latency screen

1. Latency → pick the B4 run with **All runs and sessions → (the run)**.
2. Wait about a minute for telemetry, then pull to refresh.
3. Look at the target cards, the per-metric table and the Trials table.
4. Filters: Test type = Answer; Active devices = 2; Sessions = Real classes (shows data from teacher classes only).
5. Tap **CSV** and save the file.

**Pass:**
- Target cards: "Word to dots" (median, n = 12) and, for an answer run, "Answer to verdict" and "Slowest answer", each green or red.
- Trials table: 12 rows for B4.
- Warm-ups appear nowhere: B5 shows exactly 5 answer trials.
- The CSV opens in Sheets/Excel with one row per trial and columns C1–C4, T1–T11, active_devices, rssi_dbm, audio_duration_ms and result.

## B9. SQL (after the runs)

```sql
-- Every run ended and the device was given back; active devices recorded (1-device runs: {1}, 2-device runs: {2})
select r.started_at, d.device_code, s.latency_test_type, r.end_outcome,
  (select count(*) from device_commands c where c.session_id = r.session_id
     and c.command_type = 'display_chunk' and coalesce(c.payload->>'chunk', '') <> '') as words,
  (select count(*) from answer_timings a where a.session_id = r.session_id) as answers,
  (select count(*) from answer_timings a where a.session_id = r.session_id and a.result is not null) as results,
  (select array_agg(distinct x.n) from (
     select c.active_devices as n from device_commands c where c.session_id = r.session_id
     union all select a.active_devices from answer_timings a where a.session_id = r.session_id) x) as active_devices
from latency_test_runs r join sessions s on s.id = r.session_id left join devices d on d.id = r.device_id
order by r.started_at desc limit 10;

-- Warm-ups leave no timing row: timing_rows = test_answers
select c.session_id,
  count(*) filter (where c.payload->>'press_id' like 'warmup%') as warmups,
  count(*) filter (where c.payload->>'press_id' not like 'warmup%') as test_answers,
  (select count(*) from answer_timings a where a.session_id = c.session_id) as timing_rows
from device_commands c where c.command_type = 'latency_test_answer' group by c.session_id;

-- The runner's own log rows (start, finish, lost answers, recovered runs)
select created_at, level, event, message from system_logs
where event in ('latency_run_started', 'latency_run_finished', 'latency_trial_lost', 'latency_test_recovered',
                'latency_test_started', 'latency_test_ended')
order by created_at desc limit 30;
```

**Pass:**
- every `end_outcome` is filled, mostly `restored`;
- `active_devices` is `{1}` for 1-device runs and `{2}` for 2-device runs;
- `timing_rows` = `test_answers` (the warm-ups add none);
- a started and a finished log row for each run.

Each warm-up also leaves two expected warning rows: `answer_rejected` ("no word was on the display") and `telemetry_item_rejected` ("press_id must be a uuid"). They are how the warm-up stays out of the data.

## What to send back (3b)

- Pass or fail for B1–B9.
- A screenshot of the B8 target cards, and the B9 query results.
- The CSV from B8.

---

# Phase 3c phone checklist: latency in teacher reports

Same preview APK, built from `feature/phase3c-latency-reports`. Sign in as a **teacher**. You need one finished session where both v8.0 devices answered a few words, using NEXT and BACK on some of them. If you have a v7.9 device, include one learner on it.

Wait about a minute after the session ends before checking: device times arrive with the device's telemetry.

## C1. Review screen

1. Open the finished session → **Review** → filter **All**.
2. Each student's row for a word shows a button line: `NEXT 4 · BACK 2 · ANSWER 2 (+1 too short)`.
3. Tap a row that had voice tries to expand it. Under each try is a timing line:
   `Recording 1.8 s · Upload 120 ms · Server 1.3 s · Groq 640 ms · Answer → verdict 2.9 s · Press → feedback 4.9 s`.
4. Repeat for the v7.9 learner, if you have one.
5. TalkBack on: the row reads out the button counts.

**Pass:**
- The button counts look like what the learner did.
- Each v8.0 try has a timing line. The v7.9 learner's tries show `Timing —` and the row shows `Buttons —`.
- Re-grading still works as before.

## C2. Analytics tab

1. Analytics → scroll to **RESPONSE SPEED (V8.0 DEVICES)**. The period's sessions are listed, newest first.
2. Tap the session. You see:
   - **Whole session**: Answer → verdict (median / p90), Press → feedback (median / p90), Groq (median), Word → dots (median), NEXT / BACK per word;
   - one block per student, with the same figures except Word → dots.
3. Tap an old session from before v8.0.
4. Switch the period (Today / This Week …).

**Pass:**
- The figures appear, and the student blocks have no Word → dots line.
- The old session says "No timing in this session".
- The list follows the period.
- The class cards, accuracy and student cards above are the **same numbers as before** this APK.

## C3. CSV

1. Export the session's CSV (session or review screen → CSV) and open it in Sheets or Excel.
2. Check the columns:
   - **The first 44 columns are the same as before**, in the same order, from `session_name` to `try_recording_saved`.
   - The new columns come after them, starting `try_press_id`, `try_firmware_version`, `try_clock_synced`, then the times `try_press_at_utc` … `try_device_result_at_utc`, then the `try_…_ms` durations, then `word_next_presses` … `word_answer_taps`.
3. Check one v8.0 try's values.

**Pass:**
- The `_utc` times look like `2026-12-13T05:52:20.148Z`: UTC, with milliseconds.
- `try_answer_to_verdict_corrected_ms` matches the review screen's "Answer → verdict" for that try.
- The v7.9 rows have empty new columns.
- The existing columns' values match an export made with the previous APK.

## C4. PDF session report

1. Export the session's PDF.
2. After "Speech grading agreement" there is a **Latency summary** table: Whole session plus one row per student, with Word → dots for the session only.
3. Look at the data dictionary on the last pages:
   - every new column is listed with its meaning;
   - a "Latency metrics (firmware v8.0)" table explains T1–T11, C1–C4, clock correction, median / p90, and how each figure is calculated;
   - the first paragraph says the existing time columns are **Asia/Manila** and the new `_utc` ones are **UTC with milliseconds**.
4. The student and period PDFs also have the new dictionary rows, but no Latency summary section.

**Pass:**
- Everything above is present.
- Accuracy, response time, ranks and agreement are the same as in a PDF made with the previous APK.
- A session with no v8.0 timing says "No timing in this session".

## C5. No test sessions in teacher reports

1. Run a short admin latency test (Phase 3b, B4).
2. Then, as the teacher, look at Analytics (all periods), the sessions list and a period report (PDF and CSV).

**Pass:** no "Latency test · …" session and no TEST01 learner appear anywhere.

## C6. SQL (compare with the screens)

Replace `SESSION_ID` with the session's id.

```sql
-- Timing per try (compare with the review screen)
select sw.word, aa.attempt_no, aa.result, t.firmware_version,
       extract(epoch from (t.release_at - t.press_at)) * 1000         as recording_ms,
       extract(epoch from (t.stt_finished_at - t.stt_started_at)) * 1000 as groq_ms,
       extract(epoch from (t.device_result_at - t.press_at)) * 1000    as press_to_feedback_ms
from answer_attempts aa
join session_words sw on sw.id = aa.session_word_id
left join answer_timings t on t.answer_attempt_id = aa.id
where sw.session_id = 'SESSION_ID'
order by sw.order_index, aa.student_id, aa.attempt_no;

-- Button counts per student per word (compare with the review rows)
select sw.word, s.full_name, b.next_presses, b.back_presses, b.answer_holds, b.answer_taps
from word_button_counts b
join session_words sw on sw.id = b.session_word_id
join students s on s.id = b.student_id
where b.session_id = 'SESSION_ID'
order by sw.order_index, s.full_name;
```

**Pass:**
- Recording, Groq and Press → feedback match the review screen, within rounding.
- The counts match the button lines.
- v7.9 tries have an empty `firmware_version` and empty times.

## C7. "Timing data still arriving" note

1. Finish a session where v8.0 devices answered. Within 2 minutes, open its Review screen, or the session's report/export screen.
2. Under Export PDF / Export CSV a note shows: "Timing data still arriving (X of Y answers) — refresh in a moment", with **Refresh**.
3. Tap **Export CSV** while the note is showing.
4. Wait, or tap Refresh now and then.
5. Look at the Analytics tab and the student's page right after a session: they show the same note while that session's times come in.

**Pass:**
- Export works while the note is showing (it never blocks).
- The note disappears by itself once 2 minutes have passed and every answer has T1, T4 and T11 (it rechecks every 15 s).
- A session finished more than 30 minutes ago never shows the note.

## What to send back (3c)

- Pass or fail for C1–C6.
- Screenshots of a review try's timing line and of the Analytics session block.
- The CSV and the PDF from C3–C4.
