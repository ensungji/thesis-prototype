# Firmware v8.0 bench test (one device)

Run this on **one** device flashed with v8.0 (`firmware/builds/FLASHING.md`). The other device stays on v7.9. Keep the serial console open at 115200 the whole time and save its output to a text file.

Each test has steps for the person at the bench, what they should see and hear, and the SQL to run in the Supabase SQL editor afterwards. The SQL uses `DOTS-0001`; replace it with the device you flashed.

**Stop and roll back to v7.9** (FLASHING.md, "Rolling back") if any of these happen:

- the dots rise, hold or drop differently from v7.9, or a sound is different;
- NEXT, BACK or ANSWER feel slower or miss presses;
- the device restarts by itself (the console shows `[BOOT] Last restart: WATCHDOG`, `CRASH` or `BROWNOUT`);
- an answer isn't graded.

## When the device sends its timing (v8.0)

- **Right after every answer**, on the answer's own connection (a new one if the server already closed it).
- **In a quiet moment**, when the dots are down and no command has arrived for **8 seconds**, but **only if no session is running** (the last session command was Pause or Finish, or none since the device started) **or 10 or more items are waiting**. A word arriving counts as a session running.
- **Never while the dots are up.**

During a quiet-moment send the device leaves Realtime for 1–3 seconds (the app shows it as busy "sync"). A command sent in that gap is missed, which is why it doesn't happen during a running session.

## Before you start

1. After flashing, with **no session running** in the app, the console shows `[BOOT] Firmware v8.0 for DOTS-0001` and, within about 30 seconds, `[TEL] Idle window: N item(s) + clock sync`, `[CLK] Server sync: offset ..., best round trip ...` and `[TEL] Sent N item(s), 0 refused`.
2. Copy into your notes: the `[MEM] ... (end of setup)` line, one of the minute-by-minute `[MEM]` lines, and every `[CLK] Sample` line.

```sql
-- 0. The device, its clock syncs (LT-01: record round trip / error as measured)
select id, device_code, status, paired_student_id from devices order by device_code;

select c.created_at, round(c.offset_ms::numeric, 1) as offset_ms, round(c.rtt_ms::numeric) as rtt_ms,
       round((c.rtt_ms / 2)::numeric) as error_ms
from device_clock_syncs c join devices d on d.id = c.device_id
where d.device_code = 'DOTS-0001'
order by c.created_at desc limit 12;
```

Expect three rows per sync. Write the round trips down as they are; nothing is tuned to make LT-01 pass.

## 1. A normal answer

**Steps.** In the app, start a normal session with the learner paired to this device and send a short word, for example `cat`. Hold ANSWER, say the word, let go.

**Expect.** The same sounds and dots as v7.9: listening beep, "got it" beep, result sound; dots drop if correct. The console shows `[TEL] Window ... ms` and `[TEL] Sent N item(s), 0 refused` right after the result sound.

If the console instead shows `[TEL] The answer's connection was closed by the server - using a new one`, copy that line into your notes. The next line should still be `[TEL] Sent N item(s), 0 refused`. That line means the server closed the connection and the device switched to a new one cleanly.

```sql
-- 1a. The press: every device and server time filled, v8.0, clock synced.
--     app_press_seen_at / app_result_seen_at stay empty until the app update (Phase 3).
select a.created_at, a.result, a.firmware_version, a.clock_synced, a.rssi_dbm, a.active_devices,
       a.press_at, a.press_event_received_at, a.release_at, a.upload_done_at,
       a.function_received_at, a.audio_received_at, a.stt_started_at, a.stt_finished_at,
       a.result_saved_at, a.device_result_at, a.audio_duration_ms, a.answer_attempt_id
from answer_timings a join devices d on d.id = a.device_id
where d.device_code = 'DOTS-0001'
order by a.created_at desc limit 3;

-- 1b. The durations (ms)
select m.created_at, m.word, m.press_to_feedback_ms, m.recording_ms, m.upload_tail_ms,
       m.answer_to_verdict_device_ms, m.backend_ms, m.stt_ms,
       m.press_to_server_ms, m.press_to_server_corrected_ms, m.device_clock_error_ms
from answer_timing_metrics m join devices d on d.id = m.device_id
where d.device_code = 'DOTS-0001'
order by m.created_at desc limit 3;

-- 1c. The admin latency log (student code only, no names)
select l.created_at, l.message, l.meta->>'kind' as kind
from system_logs l join devices d on d.id = l.device_id
where d.device_code = 'DOTS-0001' and l.event = 'latency'
order by l.created_at desc limit 5;

-- 1d. Problems (expect no rows)
select l.created_at, l.level, l.event, l.message, l.meta
from system_logs l join devices d on d.id = l.device_id
where d.device_code = 'DOTS-0001' and l.created_at > now() - interval '3 hours'
  and l.event in ('telemetry_rejected', 'telemetry_item_rejected', 'telemetry_failed',
                  'latency_write_failed', 'answer_rejected', 'grade_failed')
order by l.created_at desc;
```

**Pass:** one row in 1a with `firmware_version = v8.0`, `clock_synced = true` and every time from `press_at` to `device_result_at` filled; 1b shows plausible durations (`recording_ms` ≈ how long ANSWER was held); one `answer` row in 1c; nothing in 1d.

## 2. Button counters (scripted)

**Steps.** In the same session, send a word of **6 to 10 letters** (two parts), for example `butterfly`. Wait at least **1 second between presses**, and do exactly this:

| # | Press | Expect |
|---|---|---|
| 1 | NEXT | page sound, part 2 shows |
| 2 | NEXT | "edge" sound (already at the last part) |
| 3 | BACK | page sound, part 1 shows |
| 4 | BACK | "edge" sound (already at the first part) |
| 5 | ANSWER, a quick tap (under ⅓ s) | error sound ("too short") |
| 6 | ANSWER held, say the word | result sound |

```sql
-- 2. Counters for that word (sent right after the answer in step 6)
select sw.word, c.next_presses, c.back_presses, c.edge_presses, c.page_changes,
       c.answer_taps, c.answer_holds, c.updated_at
from word_button_counts c
join session_words sw on sw.id = c.session_word_id
join devices d on d.id = c.device_id
where d.device_code = 'DOTS-0001'
order by c.updated_at desc limit 3;
```

**Pass:** `next 2, back 2, edge 2, page 2, taps 1, holds 1` for that word. Write down any difference exactly; it's LT-09's first data point.

## 3. Word sent, dots up, clear

**Steps.** Send a short word (for example `dog`). Wait 5 seconds. Press **Clear display** in the app. Then **wait 20 seconds without touching anything**.

**Expect.** **No** `[TEL] Idle window` line: the session is still running, so the timing waits (fewer than 10 items queued). It is sent after Pause or Finish in test 4, so **run 3a–3c after test 4**.

```sql
-- 3a. Command timing: the word has device_received_at (C3) and displayed_at (C4).
--     Clears and session events have none (by design). app_sent_at stays
--     empty until the app update (Phase 3).
select c.created_at, c.command_type, c.payload->>'chunk' as chunk, c.app_sent_at,
       c.device_received_at, c.displayed_at, c.rssi_dbm, c.active_devices
from device_commands c join devices d on d.id = c.device_id
where d.device_code = 'DOTS-0001'
order by c.created_at desc limit 6;

-- 3b. The durations (ms). word_to_dots_ms needs app_sent_at (Phase 3);
--     send_to_dots_ms (from the server) is the figure for now.
select m.created_at, m.chunk, m.command_delivery_ms, m.dots_raise_ms, m.send_to_dots_ms,
       m.send_to_dots_corrected_ms, m.device_clock_error_ms
from command_latency_metrics m join devices d on d.id = m.device_id
where d.device_code = 'DOTS-0001' and m.chunk <> ''
order by m.created_at desc limit 5;

-- 3c. The dots latency log
select l.created_at, l.message
from system_logs l join devices d on d.id = l.device_id
where d.device_code = 'DOTS-0001' and l.event = 'latency' and l.meta->>'kind' = 'dots'
order by l.created_at desc limit 5;
```

**Pass:** the word's row has both times, `rssi_dbm` (negative) and `active_devices` (1 or 2); `dots_raise_ms` is a few hundred ms (new-word sound + staggered dots); one `dots` log row per part shown.

## 4. Pause, resume, finish

**Steps.**

1. Send a word. Wait 5 seconds.
2. Press **Pause**. Wait 20 seconds. The console shows `[TEL] Idle window: N item(s)` without "(session running...)", then `[TEL] Sent N item(s), 0 refused`. This sends the timing from test 3 and from this word.
3. Wait until `[TEL] Window ... ms` has printed and a few seconds more (the device is back on Realtime). Then press **Resume**.
4. A few seconds later, press **Finish**. Then wait 45 seconds. If anything was queued since step 2, a second `[TEL] Idle window` shows (at least 30 s after the first).

**Expect.** The same sounds as v7.9 for each, and the dots drop at pause and finish. No `[TEL] Idle window` while the session runs between Resume and Finish.

```sql
-- 4. The session commands arrived (no timing on these, by design), and no problems
select c.created_at, c.command_type, c.payload->>'chunk' as chunk
from device_commands c join devices d on d.id = c.device_id
where d.device_code = 'DOTS-0001'
order by c.created_at desc limit 6;
-- …then run 1d again (expect no rows).
```

**Pass:** sounds and dots as in v7.9; idle windows only after Pause and after Finish; nothing in 1d. Now run 3a–3c and check test 3's pass line.

## 5. Latency test answers (5 trials with an uploaded clip)

Needs migration 32 (the `latency-clips` bucket). The session from tests 1–4 must be **finished** first.

**Prepare (once).**

1. Record or make a WAV of the word `cat`: **16 kHz, mono, 16-bit PCM, at most 5 seconds**. Upload it in the Supabase dashboard: **Storage → latency-clips → Upload**.
2. Click the file → **Get URL** → choose an expiry (1 hour is plenty) → copy the URL. It starts with `https://nacknvkbcjxuthtycdzj.supabase.co/storage/v1/object/sign/latency-clips/`.
3. Start a test session on the device as the admin, and add the test word:

```sql
-- 5a. Start the test (pairs the device to TEST01; it plays the "paired" sound)
begin;
select set_config('request.jwt.claims',
  json_build_object('sub', (select id::text from profiles where role = 'admin' order by created_at limit 1),
                    'role', 'authenticated')::text, true);
select public.create_latency_test_session((select id from devices where device_code = 'DOTS-0001'), 'answer');
commit;

-- 5b. The word the clip says, in the test session
insert into session_words (session_id, word, order_index)
select r.session_id, 'cat', 0
from latency_test_runs r join devices d on d.id = r.device_id
where d.device_code = 'DOTS-0001' and r.ended_at is null
returning id, session_id;
```

Wait 30 seconds after 5a: the pairing change makes the device sync its clock first (`[CLK] Server sync` in the console).

**Run one trial at a time, 5 times.** Paste the signed URL in place of `PASTE_SIGNED_URL`. After each insert, wait for the result sound and then **at least 15 seconds** before the next one (the device is offline from Realtime while it runs a trial and would miss a command sent then).

```sql
-- 5c. One trial
insert into device_commands (device_id, session_id, command_type, payload)
select r.device_id, r.session_id, 'latency_test_answer',
       jsonb_build_object(
         'press_id', gen_random_uuid(),
         'clip_id', 'cat-v1',
         'clip_url', 'PASTE_SIGNED_URL',
         'session_word_id', (select sw.id from session_words sw
                             where sw.session_id = r.session_id order by sw.order_index limit 1))
from latency_test_runs r join devices d on d.id = r.device_id
where d.device_code = 'DOTS-0001' and r.ended_at is null
returning id, payload->>'press_id' as press_id;
```

**Expect per trial.** No listening beep; the "got it" beep after about the clip's length, then the result sound. The console shows `[TEST] Downloading the clip...` and `[TEST] Clip saved` the first time, `[TEST] Clip cached` after that, then `[TEST] Done: clip ... ms, T1 to result sound ... ms (HTTP 200)` and `[TEL] Sent N item(s), 0 refused`.

```sql
-- 5d. The 5 trials
select m.created_at, m.word, m.result, m.is_test, m.latency_test_type, m.audio_duration_ms,
       m.recording_ms, m.upload_tail_ms, m.backend_ms, m.stt_ms,
       m.answer_to_verdict_device_ms, m.press_to_feedback_ms, m.firmware_version
from answer_timing_metrics m
where m.session_id = (select r.session_id from latency_test_runs r join devices d on d.id = r.device_id
                      where d.device_code = 'DOTS-0001' order by r.started_at desc limit 1)
order by m.created_at;

-- 5e. The test commands reached the device (C3 filled, no dots for them)
select c.created_at, c.payload->>'press_id' as press_id, c.device_received_at, c.displayed_at, c.rssi_dbm
from device_commands c join devices d on d.id = c.device_id
where d.device_code = 'DOTS-0001' and c.command_type = 'latency_test_answer'
order by c.created_at desc limit 5;

-- 5f. One latency log row per trial ("TEST01 · 'cat' answer → ...")
select l.created_at, l.message
from system_logs l
where l.event = 'latency' and l.session_id = (select r.session_id from latency_test_runs r join devices d on d.id = r.device_id
                                             where d.device_code = 'DOTS-0001' order by r.started_at desc limit 1)
order by l.created_at;
```

**Pass:** 5 rows in 5d with `is_test = true`, the same `audio_duration_ms`, `recording_ms` ≈ the clip length, and every duration filled; 5 rows in 5e with `device_received_at`; 5 rows in 5f.

**End the test** (puts the device's previous learner back):

```sql
-- 5g.
begin;
select set_config('request.jwt.claims',
  json_build_object('sub', (select id::text from profiles where role = 'admin' order by created_at limit 1),
                    'role', 'authenticated')::text, true);
select public.end_latency_test_session((select r.session_id from latency_test_runs r join devices d on d.id = r.device_id
                                        where d.device_code = 'DOTS-0001' and r.ended_at is null));
commit;
```

Then run 1d one last time (expect no rows).

## What to send back

- The saved console output.
- The `[MEM]` lines (end of setup, and a few minute-by-minute ones).
- Pass or fail for tests 1–5, with the numbers from 2 and the `[CLK]` round trips.
- Any `[TEL] The answer's connection was closed by the server` lines.

## Notes for Phase 3 (app)

- **After a "sync" rejoin**, the app compares the device's `showing` with the current word and re-sends the word if they differ. Today the app skips a re-send for a rejoin less than 15 s after `busy` ends (the after-answer rule). For a `busy: "sync"` rejoin, the app must check `showing` instead. With the v8.0 rule, a sync during a session only happens when 10+ items are waiting, but if it does and a word was sent in that 1–3 s gap, this re-send is what recovers it.
- **Dots test runner:** pause about 10 s every 10 trials, so a quiet-moment send can run outside a session. That send only starts once the device has had **8 s** with no command. It then keeps the device off Realtime for about 1–3 s plus the reconnect, so a trial sent at 10 s could land in the gap. Make the pause **at least 15 s**, or better, wait for the device's presence to come back (busy cleared after `"sync"`) before the next trial.
- The live answer timer starts only on `busy === "answer"` with a `press_id`. `busy: "sync"` is not an answer.
- Test answers carry `test: true` and no `press_at`.
- If a session is never paused or finished (for example, the app was closed), the device treats it as running. Timing then waits for the next answer, or for 10+ items. Items still waiting are lost if the device is switched off, which never affects a grade.
