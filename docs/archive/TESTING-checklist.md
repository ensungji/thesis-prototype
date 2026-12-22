# Braille D.O.T.S. — Test checklist for the AUDIT.md fixes

Branch `fix/audit`. One section per audit finding that was fixed. Each step says
what to do (**Do**) and what you should see if it works (**Expect**). If a step
fails, note the section number and step, and paste what you saw.

Findings not listed here were not changed: 0.2 (change the Wi-Fi password, your
job), 1.5 (already fixed by commit 641d906 before the audit work), 6.2 (EAS
environment, your job), Pillar 7 (evaluation only).

---

## A. Automated checks (already run, all passing)

| Check | Command | Result |
|---|---|---|
| App types | `cd mobile && npx tsc --noEmit` | pass |
| App lint | `cd mobile && npx expo lint` | pass (0 errors, 12 old warnings) |
| Firmware | `cd firmware && pio run -e dots1` (also dots2, dots3) | pass |
| Edge functions | `npx deno check -q supabase/functions/**/*.ts` (all 6 files) | pass |
| Migrations + policies | `cd supabase/tests/policy-check && npm install && npm run check` | 14 migration runs + 38 behaviour checks pass |

The policy check runs every migration against a stand-in schema in an
in-memory Postgres. It never touches your database. It proves the SQL runs and
the rules behave as intended on that stand-in, not on your real tables, so the
hand tests below still matter.

---

## B. Setup before the hand tests

1. Run the migrations in the order from Phase 4 (01–07, 09–13, then 08 after
   the new app is installed). Do **not** run `LATER_…sql.txt`.
2. Deploy the functions:
   ```
   npx supabase functions deploy reset-teacher-password
   npx supabase functions deploy create-teacher
   npx supabase functions deploy grade-answer
   npx supabase functions deploy register-device
   npx supabase functions deploy set-teacher-active
   ```
3. Flash one device with the current firmware (`pio run -e dots1 -t upload`,
   GPIO5 unplugged during upload). No `secrets.ini` yet. Open the serial
   monitor: `pio device monitor`. The banner must say **v7.3**.
4. Install a new app build (EAS dev or preview build, not a JS reload: the
   permission and scheme changes are native).
5. Accounts: one admin, two teachers (**Teacher A**, **Teacher B**). Teacher A
   has two students (call them **Ana** and **Ben**); Teacher B has one
   (**Bea**). A student can only join a session with a paired device, so pair:
   Ana → DOTS-0001 (the flashed one, on the bench), Ben → DOTS-0002, Bea →
   DOTS-0003. DOTS-0002 and 0003 can stay switched off; they only need to have
   booted once so they exist in the devices table.
6. For the security tests (section S), open Git Bash and set these once:
   ```bash
   URL=https://nacknvkbcjxuthtycdzj.supabase.co
   ANON='<anon key from mobile/.env>'
   token() { curl -s "$URL/auth/v1/token?grant_type=password" -H "apikey: $ANON" \
     -H "Content-Type: application/json" -d "{\"email\":\"$1\",\"password\":\"$2\"}" \
     | sed -n 's/.*"access_token":"\([^"]*\)".*/\1/p'; }
   A=$(token teacherA@example.com 'passwordA')
   B=$(token teacherB@example.com 'passwordB')
   ADMIN=$(token admin@example.com 'passwordAdmin')
   echo ${#A} ${#B} ${#ADMIN}   # three numbers well above 100 = all logged in
   ```
   Get user ids when a step needs them from the SQL editor:
   `select id, email, role from profiles;`

Braille patterns used below: **C** = dots 1+4, **A** = dot 1, **T** = dots
2+3+4+5. So **CAT** on three cells raises 2 + 1 + 4 = 7 pins.

---

## Firmware (one cell, serial monitor open)

### 1.4 Coils are controlled from the first moment of boot
1. **Do:** Power the device off. Watch the cells closely and power it on.
   **Expect:** No pin moves at any point during boot, including the first
   second. The serial log starts with `=== BRAILLE D.O.T.S. v7.3`.
2. **Do:** Press the ESP32's reset button 5 times, a few seconds apart.
   **Expect:** No pin twitches on any reset.
3. **Do:** Listen during boot.
   **Expect:** No 2-second test tone (it's off), only the ready sound once
   Realtime connects.
4. Hardware item for your teammate: 10 kΩ pull-up from /OE to 3.3 V. Without
   it, a twitch in the few microseconds before the code runs is still possible.

### 1.2 "New word" sound plays before the pins rise
1. **Do:** Teacher A starts a Live session with Ana and sends **CAT**.
   **Expect:** You hear the new-word chime first, and the pins rise only after
   it ends (about 0.4 s later). Not at the same time.
2. **Expect (serial):** `[CMD] Chunk received: 'CAT' (3 letters)`, then
   `[SHOW] 'CAT' on 3 cell(s)`, in that order, after the chime.
3. **Expect (cells):** Cell 1 dots 1+4, cell 2 dot 1, cell 3 dots 2+3+4+5. All
   others down.

### Firmware 60 s timeout (backstop when the app can't clear)
1. **Do:** Send **CAT** (Live). As soon as the pins are up, turn on airplane
   mode on the phone so the app can't send a clear.
2. **Expect:** At 60 s after the word went up, the pins drop by themselves.
   Serial: `[SAFETY] 60s firmware timeout` then `[SAFETY] All coils OFF`.
3. **Do:** Turn airplane mode off.
   **Expect:** The app catches up (see 5.2). Nothing raises the pins again.

### 1.1 Heat limit across words
Uses the defaults (limit 60 s of "heat", hold counted at its real power
≈ 0.76, resume below 10 s, cooling at half the heating rate). Same word each
time so the same coils heat up. Serial prints `[HEAT] hottest coil …` every
5 s while any coil is warm.
1. **Do:** Live session. Send **CAT**. Don't clear it; let it auto-clear at 60 s.
   **Expect:** `[HEAT]` climbs to about 46 s.
2. **Do:** Within 2 s of the auto-clear, send **CAT** again (tap "Re-send
   Anyway" when asked).
   **Expect:** The pins rise normally.
3. **Expect:** About 20 s later the pins drop by themselves. Serial:
   `[SAFETY] Heat budget used up - cooling down`.
4. **Do:** Immediately send any word.
   **Expect:** The pins stay down and the device plays the error sound.
   Serial: `[SAFETY] Cooling down - word refused`.
5. **Expect:** About 100 s after step 3, serial:
   `[SAFETY] Cooled down - words allowed again`.
6. **Do:** Send **CAT** again.
   **Expect:** It shows normally.
7. **Do (tuning):** If the coils felt hot during step 2, lower `HEAT_LIMIT_MS`
   in `main.cpp` and repeat. Note the value that's safe for your coils.

### 1.3 Wi-Fi unplugged mid-word: dots drop
1. **Do:** Send **CAT**. While the pins are up, switch off the Wi-Fi router or
   hotspot the device uses.
2. **Expect:** Within a few seconds the pins drop. Serial:
   `[RT] Disconnected. Will retry...` and `[SAFETY] All coils OFF`.
   They must drop no later than 60 s in any case.
3. **Do:** Leave Wi-Fi off for 2 minutes.
   **Expect:** Serial `[WiFi] Still lost after 2 min — restarting`, and the
   device reboots with no pins moving (1.4).
4. **Do:** Turn the Wi-Fi back on.
   **Expect:** The device reconnects and plays the ready sound. No pins rise
   until a word is sent.

### 1.3 + 4.1 Answer upload: dots drop, the right word is graded
1. **Do:** Live session, send **CAT** to Ana's device.
2. **Do:** Hold ANSWER. After the "listening" beep, say "cat", then release.
   **Expect:** The pins drop right after the beep, before you speak. Serial
   `[MIC] Recording + streaming... (release ANSWER to stop)` then
   `[SAFETY] All coils OFF`.
3. **Expect:** After release, a "checking" sound, then the correct sound.
   Serial `[ANS] HTTP 200` and `[ANS] >>> correct  (heard: "cat")`.
4. **Expect (app):** Ana's answer for CAT appears as correct in the session's
   answer list within a few seconds.
5. **Expect (pins stay down):** After the device reconnects (about 1–3 s), the
   pins do **not** rise again on their own (approved: no auto re-send after an
   answer). The app shows no "Re-sent" toast.
6. **Do (SQL editor):**
   ```sql
   select a.word, a.is_correct, a.needs_review, sw.word as word_row, a.session_word_id
   from word_attempts a join session_words sw on sw.id = a.session_word_id
   order by a.attempted_at desc limit 3;
   ```
   **Expect:** The newest row has `word` CAT and `word_row` CAT (the
   session_word_id points at the CAT row).
7. **Do (late answer):** Timed Sequence with two words of 10 s each, e.g.
   **CAT** then **DOG**. During CAT, hold ANSWER and keep talking until CAT's
   time is over (the app clears and goes to the break), then release and say
   "cat".
   **Expect:** Device plays the **review** sound. In the app the answer is
   listed against **CAT** as needs review, never against DOG. Admin → Logs
   shows `answer_graded` with `late: true`.

### 1.6 Logging and platform pin
1. **Do:** Watch the serial log during a session.
   **Expect:** No full JSON lines starting with `→ Supabase:` or
   `← Supabase:` (only short `[RT]`, `[CMD]` lines).
2. **Do:** Uncomment `#define DEBUG_LOG` in `main.cpp`, build and flash.
   **Expect:** The full JSON lines appear again. Comment it out again after.
3. **Do (Git Bash):** `cd firmware && PYTHONIOENCODING=utf-8 pio pkg list -e dots1`
   **Expect:** `Platform espressif32 @ 7.0.1 (required: espressif32 @ 7.0.1)`.

### 3.4 Per-device secret (optional until you lock down anon access)
Do this on one device first.
1. **Do:** Make a secret and its hash, and store the hash (steps 1–3 in
   `supabase/migrations/20261019121300_device_secrets.sql`).
2. **Do:** `copy firmware\secrets.ini.example firmware\secrets.ini`, put the
   secret on the `dots1` line, build and flash.
   **Expect:** Serial `[REG] HTTP 200: [{"id":"...","paired_student_id":...}]`.
   The device works as before.
3. **Do:** Answer a word.
   **Expect:** Graded normally (`[ANS] HTTP 200`).
4. **Do:** Change one character of the secret in `secrets.ini`, build, flash.
   **Expect:** Serial `[REG] HTTP 403` repeating every 5 s; Admin → Logs shows
   `device_rejected` with "wrong device secret". Put the right secret back.
5. **Do:** `git status`
   **Expect:** `secrets.ini` is **not** listed (it's ignored).

---

## App

### 2.1 Timed Sequence keeps the remaining time on pause / resume
1. **Do:** Timed Sequence with 2 words, 30 s each. Launch. Start a stopwatch
   when the first word's pins rise.
2. **Do:** When the app shows about **20s** left, tap **Pause Timer**.
   **Expect:** The countdown freezes at about 20s. The pins drop.
3. **Do:** Wait 30 s. Tap **Resume Timer**.
   **Expect:** The countdown continues from about 20s (not 30s). The same word
   is sent again and the pins rise.
4. **Expect:** The word ends when the countdown hits 0. Stopwatch total minus
   the 30 s pause is about 30 s (within 1–2 s).
5. **Do:** Repeat steps 2–3 with the session's **Pause** button (the one that
   pauses the whole session) instead of Pause Timer, then **Resume**.
   **Expect:** Same: it resumes with the time that was left.
6. **Do:** Pause during the 20 s **Student Break**, wait, resume.
   **Expect:** The break continues with its remaining time; no word is sent
   during the break. After the break, word 2 starts with its full 30 s.
7. **Do:** On your slowest phone, run a 60 s word and time it.
   **Expect:** It ends within about 1 s of 60 s on the stopwatch.

### 2.2 Back button asks before leaving a live session
1. **Do:** During a running session, press Android Back (or swipe back, or the
   header back arrow).
   **Expect:** Alert "Leave live session?" with **Stay** and **Pause & leave**.
2. **Do:** Tap **Stay**.
   **Expect:** You stay; the session keeps running; pins unchanged.
3. **Do:** Press Back again, tap **Pause & leave**.
   **Expect:** The device plays the pause sound, pins drop, the app leaves the
   screen. Reopen the session: it shows **Paused**.
4. **Do:** Press Back on a session that is pending, paused or finished.
   **Expect:** No alert; it just goes back.

### 2.3 Going to the background clears the device
1. **Do:** Running Live session with **CAT** up. Press the phone's Home button.
   **Expect:** Within a second or two the device plays the pause sound and the
   pins drop. Reopen the app: the session is Paused.

### 2.4 Login survives a long sleep
1. **Do:** Log in, then leave the phone locked for more than 1 hour.
2. **Do:** Unlock, open the app, open a session and refresh.
   **Expect:** Data loads; no login error and no bounce to the login screen.

### 4.2 Clears reach devices marked offline
1. **Do:** Live session, send **CAT**. In the SQL editor:
   `update devices set status = 'offline' where device_code = 'DOTS-0001';`
2. **Do:** In the app tap **Pause** (or Clear Display).
   **Expect:** The pins drop anyway.
3. **Do:** Resume and send a word.
   **Expect:** The word reaches the device although the database said offline.
4. **Do:** Put the status back:
   `update devices set status = 'connected' where device_code = 'DOTS-0001';`

### 4.3 Analytics and dashboard don't reload on every answer
1. **Do:** Open **Analytics**. Have the device answer one word.
   **Expect:** The numbers update about 1.5 s after the answer, once.
2. **Do:** Switch to another tab. Answer two words. Switch back to Analytics.
   **Expect:** The numbers are up to date as soon as you return.
3. **Do:** On the **Dashboard**, change a session (start / finish one on
   another phone or in the SQL editor).
   **Expect:** The dashboard updates about 1.5 s later.

### 4.4 One answer per student per word
1. **Do:** Live session, send **CAT**. Tap **Mark correct** (✓) for Ana before
   she answers. Then have her answer by voice, saying "dog".
   **Expect:** Ana has **one** CAT entry. It stays **correct** (the teacher's
   grade stands); the transcript "dog" and the recording are added to it.
2. **Do:** Send **SUN**. Ana answers "sun" by voice. The pins drop (1.3), so
   tap **Pause** then **Resume**: that re-sends the same SUN. Ana answers again,
   saying "dog".
   **Expect:** One SUN entry, showing the **newest** voice result (wrong,
   heard "dog"). (Re-send Anyway would not test this: it makes a new SUN word.)
3. **Do (SQL):**
   ```sql
   select session_word_id, student_id, count(*) from word_attempts
   where session_word_id is not null group by 1, 2 having count(*) > 1;
   ```
   **Expect:** No rows.

### 4.5 The countdown doesn't re-render the whole screen
1. **Do:** Run a Timed Sequence with a long answer list visible (scroll the
   answers while the timer runs).
   **Expect:** Scrolling stays smooth; the list doesn't flicker or jump each
   second. (Optional: React DevTools "Highlight updates" shows only the timer
   card updating each second.)

### 4.6 Word order, shuffle, device loading
1. **Do:** Timed Sequence: add **CAT**, **DOG**, **SUN**. Delete DOG. Add
   **BEE**.
   **Expect:** Order CAT, SUN, BEE, and it stays that way after leaving and
   reopening the session.
2. **Do:** Tap **Shuffle**. Leave and reopen the session.
   **Expect:** The shuffled order is kept exactly.
3. **Do:** Turn on airplane mode, tap Shuffle.
   **Expect:** Toast "Couldn't save the new order"; after reconnecting and
   reopening, the order is the one saved before (not half-shuffled).
4. **Do:** Live session with Teacher A while Teacher B pairs/unpairs their own
   device.
   **Expect:** Teacher A's session screen doesn't change or reload.

### 5.1 Offline: queued grades sync once, Finish isn't lost
1. **Do:** Live session with Ana and Ben. Send **CAT**. Turn on airplane mode.
   **Expect:** After a few seconds, a red **Offline** banner at the top.
2. **Do:** Tap ✓ for Ana and ✗ for Ben. Then tap **Pause**, then **Finish
   Session**.
   **Expect:** The banner shows the number of changes waiting (3 or more).
   The screen shows Finished.
3. **Do:** Turn airplane mode off.
   **Expect:** A green **Back online** banner while it syncs, then it hides.
4. **Do (SQL):**
   ```sql
   select status, finished_at from sessions where id = '<session id>';
   select student_id, is_correct, graded_by, count(*) over (partition by student_id)
   from word_attempts where session_id = '<session id>';
   ```
   **Expect:** status **finished** with a finished_at (not paused). One row for
   Ana (correct) and one for Ben (wrong), each count 1, `graded_by` teacher.
5. **Do:** Repeat, but tap Finish while the banner says "syncing" (turn
   airplane mode off and tap Finish right away).
   **Expect:** Status still ends as **finished**.

### 5.2 A failed clear is re-sent when the phone comes back
1. **Do:** Live session, send **CAT**. Turn on airplane mode. Tap **Pause**.
   **Expect:** The pins stay up (the clear couldn't be sent).
2. **Do:** Turn airplane mode off within 30 s.
   **Expect:** Within a few seconds of the banner going green, the pins drop
   (before the device's own 60 s timer).

### Device presence: no automatic re-send right after an answer
Covered in "1.3 + 4.1" step 5. Also:
1. **Do:** Live session, send **CAT**, then power the device off and on again
   (without answering).
   **Expect:** When it's back, the app shows a toast "DOTS-0001 is back
   online" with "Re-sent "CAT" to Ana's device.", and the pins rise again.
   (Re-send still happens after a power cut, just not after an answer.)

### 6.1 Analytics numbers match a hand count
Use a fresh test teacher so earlier tests don't mix in. As admin, create
**Teacher C**. Teacher A unpairs DOTS-0001 (Ana) and DOTS-0002 (Ben). Teacher C
adds two students, **Cara** and **Dan**, and pairs DOTS-0001 to Cara and
DOTS-0002 to Dan. Use the ✓ / ✗ buttons so the grades are exact.
1. **Do:** Teacher C runs a Live session with Cara and Dan, in this order:
   - Send **CAT**, tap ✓ for Cara.
   - Send **DOG**, tap ✗ for Cara.
   - Send **SUN**, tap ✓ for Cara, then change it to ✗ (same word, newest grade).
   - Send **BEE**. Cara holds ANSWER and stays silent for 2 s (the device
     plays the review sound: BEE is "needs review"). Leave BEE on screen.
   - Dan answers nothing.
2. **Hand count:** one answer per word, needs-review skipped.
   Cara = CAT ✓, DOG ✗, SUN ✗ → **1 of 3 correct = 33 %**. BEE doesn't count.
   Dan has no answers, so the class average is Cara's alone: **33 %** (not
   17 %). Total words = **3**. Cara's streak = **0** (newest counted is ✗).
3. **Do:** Without finishing, switch to the Analytics tab, **All time**.
   **Expect:** Cara 1/3 correct, 33 %, no streak shown. Dan 0/0. Class average
   33 %. Total words 3.
4. **Do:** Back in the session, while BEE is still the current word, tap ✓ for
   Cara. Return to Analytics.
   **Expect:** Cara 2/4, 50 %, streak 1 (BEE is the newest and correct).
   Class average 50 %. Total words 4.
5. **Do (SQL editor cross-check, run all four lines together):**
   ```sql
   begin;
   select set_config('request.jwt.claim.sub', '<Teacher C id>', true);
   select * from teacher_student_stats();
   commit;
   ```
   **Expect:** The same numbers as the screen.
6. **Do:** Finish the session. Move DOTS-0001 and DOTS-0002 back to Ana and
   Ben (Teacher C unpairs, Teacher A pairs).

### 6.3 Android config
1. **Do:** Android Settings → Apps → Braille DOTS → Permissions.
   **Expect:** No Microphone permission listed.
2. **Do:** `adb shell am start -a android.intent.action.VIEW -d "brailledots://"`
   **Expect:** The app opens.
3. **Do:** On your smallest phone, open Add Student and the pairing sheet and
   tap the text fields.
   **Expect:** The keyboard doesn't cover the field you're typing in.

---

## Security and server (section S)

### 0.1 reset-teacher-password (and the same check in create-teacher, set-teacher-active)
1. **Do:** Without any login (anon key only):
   ```bash
   curl -s -w ' HTTP %{http_code}\n' -X POST "$URL/functions/v1/reset-teacher-password" \
     -H "Authorization: Bearer $ANON" -H "Content-Type: application/json" \
     -d '{"teacherId":"<Teacher B id>","newPassword":"12345678"}'
   ```
   **Expect:** `{"error":"Not signed in."} HTTP 401`. (No login at all is 401;
   a logged-in non-admin is 403, next step.)
2. **Do:** Same command with `-H "Authorization: Bearer $A"` (Teacher A).
   **Expect:** `{"error":"Admins only."} HTTP 403`. Teacher B can still log in
   with their old password.
3. **Do:** With `$ADMIN`, and `teacherId` = the admin's own id.
   **Expect:** `{"error":"Not a teacher account."} HTTP 403`.
4. **Do:** In the app as admin, reset Teacher B's password.
   **Expect:** Success; Teacher B logs in with the new password.
5. **Do:** Steps 1–2 against `create-teacher` with body
   `{"email":"x@example.com","password":"12345678","full_name":"X"}`.
   **Expect:** 401, then 403; no account x@example.com is created.

### 3.2 A teacher can't change their own role or active status
1. **Do:**
   ```bash
   curl -s -w ' HTTP %{http_code}\n' -X PATCH "$URL/rest/v1/profiles?id=eq.<Teacher A id>" \
     -H "apikey: $ANON" -H "Authorization: Bearer $A" -H "Content-Type: application/json" \
     -d '{"role":"admin"}'
   ```
   **Expect:** HTTP 403 with "Only an admin can change role or active status".
2. **Do:** Same with `-d '{"is_active":true}'` and with `-d '{"is_active":false}'`.
   **Expect:** Same 403 both times.
3. **Do:** Same with `-d '{"full_name":"Teacher A"}'`.
   **Expect:** HTTP 204 (allowed).
4. **Do (SQL):** `select role, is_active from profiles where id = '<Teacher A id>';`
   **Expect:** still `teacher`, `true`.
5. **Do:** Log in as Teacher A on a phone (writes active_device_id).
   **Expect:** Login works normally.

### 3.2 / review 2: new accounts are always teachers
1. **Do:** As admin, create a teacher in the app.
   **Expect:** Works; `select role from profiles where email = '<new>'` is
   `teacher`.
2. **Do:** Check Auth → Settings: "Allow new users to sign up" is off.

### 3.3 Deactivating a teacher locks them out
1. **Do:** Teacher B is logged in on a phone. As admin, deactivate Teacher B.
   **Expect:** Toast "Teacher deactivated". Admin list shows Inactive.
2. **Do:** On Teacher B's phone, close the app fully and reopen it.
   **Expect:** It goes to the welcome / login screen, not the dashboard.
3. **Do:** Try to log in as Teacher B.
   **Expect:** An error ("User is banned" or "Your account has been
   deactivated"); no way in.
4. **Do:** Reactivate Teacher B as admin, log in again.
   **Expect:** Works.
(The other 3.3 change, refusing a login whose profile can't be loaded, can't
be triggered reliably by hand: it needs the sign-in to succeed and the very
next request to fail.)

### 3.5 / review 5: device pairing
1. **Do:** Teacher A opens Ana → Pair device.
   **Expect:** DOTS-0001 shows "Paired to this student". DOTS-0002 shows
   "With Ben — tap to move". DOTS-0003 (Teacher B's) shows **Taken**, with no
   student name.
2. **Do:** Tap DOTS-0003.
   **Expect:** Nothing happens (it can't be picked).
3. **Do:** Open Ben → Pair device, tap DOTS-0001 ("With Ana — tap to move").
   **Expect:** DOTS-0001 plays the paired sound and is now Ben's. Ana has no
   device. Reopen the list: DOTS-0002 (Ben's old one) now shows **Available**.
4. **Do:** Put it back: Ana → tap DOTS-0001 ("With Ben — tap to move"), then
   Ben → tap DOTS-0002 (Available).
   **Expect:** Ana has DOTS-0001 and Ben has DOTS-0002 again.
5. **Do:** Unpair Ana's device, then pair it again.
   **Expect:** Unpaired sound, then paired sound; both stick after reopening.
6. **Do (API, after migration 08):**
   ```bash
   curl -s "$URL/rest/v1/devices?select=device_code,paired_student_id" -H "apikey: $ANON" -H "Authorization: Bearer $A"
   curl -s -X PATCH "$URL/rest/v1/devices?device_code=eq.<Teacher B's device>" -H "apikey: $ANON" \
     -H "Authorization: Bearer $A" -H "Content-Type: application/json" -H "Prefer: return=representation" \
     -d '{"paired_student_id":null}'
   ```
   **Expect:** The list has only Teacher A's devices and free devices. The
   PATCH returns `[]` (nothing changed). Teacher B's device is still paired.
7. **Do:** Watch the green online dots in a session while turning a device on
   and off.
   **Expect:** They still change (status is written through the new function).

### Review 3: answers can't be written for another class
1. **Do:**
   ```bash
   curl -s -X PATCH "$URL/rest/v1/word_attempts?student_id=eq.<Bea id>" -H "apikey: $ANON" \
     -H "Authorization: Bearer $A" -H "Content-Type: application/json" -H "Prefer: return=representation" \
     -d '{"is_correct":false}'
   ```
   **Expect:** `[]`. Bea's answers are unchanged.
2. **Do:** Teacher A grades and overrides grades for their own students in a
   session.
   **Expect:** Works (covered in 4.4 and 5.1).

### Review 4: recordings are private to each teacher
1. **Do (SQL):** `select audio_path from word_attempts where student_id = '<Ana id>' and audio_path is not null limit 1;`
2. **Do:**
   ```bash
   curl -s -X POST "$URL/storage/v1/object/sign/answers/<that audio_path>" -H "apikey: $ANON" \
     -H "Authorization: Bearer $B" -H "Content-Type: application/json" -d '{"expiresIn":60}'
   ```
   **Expect:** An error (object not found), no `signedURL`.
3. **Do:** Same with `$A`.
   **Expect:** A `signedURL`. In the app, Teacher A can play Ana's recording.

### Review 6: shared word bank words are read-only
1. **Do:**
   ```bash
   curl -s -X DELETE "$URL/rest/v1/word_library?teacher_id=is.null" -H "apikey: $ANON" \
     -H "Authorization: Bearer $A" -H "Prefer: return=representation"
   ```
   **Expect:** `[]`; the shared words are still there.
2. **Do:** In the app, add and delete one of your own word bank words; in
   add-word, the shared words are still offered.
   **Expect:** All works.

### Review 7: you can only assign your own students
1. **Do:**
   ```bash
   curl -s -w ' HTTP %{http_code}\n' -X POST "$URL/rest/v1/session_students" -H "apikey: $ANON" \
     -H "Authorization: Bearer $A" -H "Content-Type: application/json" \
     -d '{"session_id":"<a Teacher A session id>","student_id":"<Bea id>"}'
   ```
   **Expect:** HTTP 403 (row-level security).
2. **Do:** Assign Ana to a session in the app.
   **Expect:** Works.

### Review 8: a deactivated admin isn't an admin
1. **Do (SQL):** with a second, spare admin account:
   `update profiles set is_active = false where email = '<spare admin>';`
2. **Do:** Log in as the spare admin and call reset-teacher-password (0.1
   step 2 with their token).
   **Expect:** `Admins only.` HTTP 403. Set `is_active = true` again after.

### 3.6 Repo hygiene
1. **Do:** `git status` after running any `supabase` command.
   **Expect:** Nothing under `supabase/.temp/` is listed.
2. **Do:** `git ls-files | findstr /i "secrets.h secrets.ini .env"`
   **Expect:** Only `firmware/secrets.ini.example`.

---

## Branch fix/bugs: C1–C3

### C1 Admin Logs: Export as CSV (needs a new app build: expo-sharing)
1. **Do:** Log in as admin, open **System Logs**, tap the **Errors** filter,
   then tap **Export** (top right).
   **Expect:** The Android share sheet opens with a file named like
   `dots-logs-errors-2026-11-07-1430.csv`.
2. **Do:** Pick **Save to Drive** (or Files / email it to yourself) and open
   the file in Google Sheets or Excel.
   **Expect:** A header row (`created_at, local_time, level, source, event,
   message, user_id, device_id, session_id, meta`), then exactly the rows that
   were on screen, newest first, all with level `error`. Messages with commas
   or line breaks stay in one cell.
3. **Do:** Tap **All**, scroll down until more logs load, tap **Export**.
   **Expect:** The file has every row loaded on screen (more than 50), not
   only the first page.
4. **Do:** Pick a filter with no logs.
   **Expect:** **Export** is greyed out and does nothing.
5. **Do (old build only):** On a build made before this change, tap
   **Export**.
   **Expect:** No crash. The share sheet opens with the CSV as plain text
   instead of a file.

### C2 Timed Sequence: 20 s student break
1. **Do:** Timed Sequence with 3 words, 10 s each. Launch. Start a stopwatch
   when word 1 ends.
   **Expect:** The **Student Break** card shows "20s remaining of 20s" and
   counts down. The display stays cleared. Word 2 is sent after about 20 s on
   the stopwatch.
2. **Do:** In the next break, tap **Pause Timer** at about 12s left. Wait
   30 s. Tap **Resume Timer**.
   **Expect:** The countdown froze at about 12s and continues from there. No
   word is sent when you resume. Word 3 starts about 12 s later with its
   full 10 s.
3. **Do:** Repeat step 2 with the session's **Pause** button, then **Resume**
   on the Paused card.
   **Expect:** Same: the break picks up with the time that was left.
4. **Expect:** There is no break after the last word; the session finishes.

### C3 Braille preview at the top of the live screen
Use your smallest phone (or set Display size / Font size to the largest).
1. **Do:** Launch a Live session.
   **Expect:** Right under the header, above the session name, students and
   word input, a **DEVICE DISPLAY** card shows 5 empty cells and "Display
   cleared".
2. **Do:** Type **CAT**, tap **Send**.
   **Expect:** The cells show C, A, T at once, without scrolling. The Clear
   Display button is below the preview.
3. **Do:** Send a word longer than 5 letters, e.g. **ELEPHANT**.
   **Expect:** "Chunk 1 of 2" with small ‹ › buttons. › shows **ANT**; the
   pins on the device don't change.
4. **Do:** Scroll down to Grade by hand / Words sent.
   **Expect:** The preview stays pinned at the top while the rest scrolls
   under it.
5. **Do:** Clear Display, then tap the word input.
   **Expect:** The cells go empty ("Display cleared"). With the keyboard
   open, the input is still reachable and not hidden under the preview.
6. **Do:** Launch a Timed Sequence.
   **Expect:** The same preview at the top shows each word, above the
   countdown card and Pause Timer. During the Student Break it shows empty
   cells and "Display cleared · break".

---

## Branch feature/activities: Phase 1 (database + grade-answer)

Migrations 16–22 (activities, sessions type `activity`, `start_activity_session`,
`answer_attempts`, word_attempts columns, grading lock) and grade-answer v7.

### P1.1 Database checks (any time; changes nothing)
1. **Do:** Open `supabase/tests/phase1_activities_checks.sql`, paste the
   **whole file** into the SQL Editor, Run.
   **Expect (after migration 26):** 74 rows, all **PASS**, and the last row
   `TOTAL · 74 passed, 0 failed`. If there's only one teacher account, 8 rows
   are **SKIP** (`66 passed, 0 failed, 8 skipped`). (It was 59 rows up to
   migration 24; it now needs migrations 25 and 26.) Any **FAIL**: send the
   row (its detail column has the error).
   It acts as the first active admin, the first teacher with a student and
   another teacher, makes test activities, sessions and answers, turns
   maintenance mode on and off, and rolls everything back.
2. **Do (optional, on your PC):** `cd supabase/tests/policy-check`, `npm run check`.
   **Expect:** `all passed` (148 checks on a stand-in database).

### P1.2 Deploy grade-answer v7
Only after P1.1 passes:
```
npx supabase functions deploy grade-answer
```
Back to v6 if needed: `git show fix/bugs:supabase/functions/grade-answer/index.ts > supabase/functions/grade-answer/index.ts`,
deploy, then `git checkout supabase/functions/grade-answer/index.ts`.

The response gains two fields; firmware v7.4 only reads `result` and `late`:
```
{"result":"wrong","word":"CAT","transcript":"cap",...,"late":false,"locked":false,"tries":1}
```

Recent tries, for the checks below:
```sql
select sw.word, aa.attempt_no, aa.result, aa.transcript, aa.created_at,
       wa.is_correct, wa.needs_review, wa.graded_by, wa.tries
from answer_attempts aa
join session_words sw on sw.id = aa.session_word_id
left join word_attempts wa on wa.session_word_id = aa.session_word_id and wa.student_id = aa.student_id
order by aa.created_at desc limit 10;
```

### P1.3 Device tests (one device on v7.4, serial monitor open)
1. **Retries until correct.** Live session, send **CAT**. Student says "dog".
   **Expect:** serial `"result":"wrong"`, `"locked":false`, `"tries":1`; dots stay up.
   Student says "cat".
   **Expect:** `"result":"correct"`, `"tries":2`; dots drop; the app shows CAT
   correct. Query: attempt 1 wrong, attempt 2 correct; word_attempts
   is_correct true, tries 2.
2. **Correct stays correct.** If the firmware lets the student answer the same
   word again after a correct (otherwise skip; P1.1 rows 39 and 43 cover it):
   answer "dog".
   **Expect:** `"result":"wrong"`, `"locked":true`, `"tries":3`. The app still
   shows CAT correct. Query: attempt 3 wrong, word_attempts still correct.
   Admin → Logs: `CAT → wrong (heard "dog") — already correct, kept`.
3. **Late answer.** Timed Sequence; start an answer and finish it after the
   word's time is over.
   **Expect:** `"result":"review"`, `"late":true`; dots drop (as before). Query:
   the try is saved with result review; a "No answer" row for that word
   becomes the voice answer (graded_by auto, needs review).
4. **Teacher grade kept.** Before the student answers a word, grade them by
   hand (✓). Then the student answers it wrong.
   **Expect:** `"locked":false`; the app keeps the teacher's ✓. Query:
   graded_by teacher, tries 1, the try saved as wrong.
5. **Voice grades locked during the session (current app).** Tap ✗ on a
   student's voice **correct** (or a review) answer while the session runs.
   **Expect:** "Couldn't save grade" toast and the answer stays as it was
   (Phase 2 hides these buttons). Finish the session, tap ✗ again.
   **Expect:** saved. Query:
   `select is_correct, graded_by, original_is_correct, original_graded_by, regraded_at from word_attempts order by regraded_at desc nulls last limit 3;`
   shows false / teacher / true / auto / a time.
6. **No warnings.** Admin → Logs after the tests: no `try_not_saved` or
   `grade_failed` entries.

---

## Branch feature/activities: Phase 2 (admin Activities screens + follow-ups)

JS-only changes (no new native packages): a dev build picks them up with a
reload; the phone APK needs a new preview build
(`eas build --profile preview --platform android`). No database changes.

### P2.1 Admin → Activities
*(Replaced by P6.4 since migration 25: admins no longer create or edit
activities. Steps 2–12 now apply to a **teacher's** own activities, in
Sessions → Activities → Mine; Hide / Unhide is the admin's, see P6.4.)*
Sign in as the **admin**.
1. **Expect:** Admin Panel header has **Activities** (next to Logs). Tap it:
   chips **All / Draft / Published / Hidden** with counts.
2. **Do:** **New Activity**, leave the name empty.
   **Expect:** Create is disabled. Type a name, pick a level (tap it again to
   clear), optional description, **Create**.
   **Expect:** the editor opens; status **Draft**, "No words yet".
3. **Do:** type `cat`, **Add**. Then `dog's`, then `cat` again.
   **Expect:** CAT added with **20s**. "Not added: dog's (not A–Z letters only)",
   then "Not added: cat (already in the list)"; the text stays in the box.
4. **Do:** **Paste a list**: `sun, moon` (new line) `star 3 café`.
   **Expect:** preview "Will add 3: SUN, MOON, STAR" and "Not added: 3 (…),
   café (…)". **Add 3**.
5. **Do:** **From Word Bank**: search, tick two words, **Add 2**.
   **Expect:** words already in the list say "in list"; the two are added at
   the end.
6. **Do:** tap CAT's **20s** chip; − / + and the presets; 30, **Save**.
   **Expect:** 30s. − stops at 5, + at 60. The total time line updates.
7. **Do:** ↑ / ↓ on a few words, 🗑 on one. Go back to the list and open it again.
   **Expect:** the new order is kept; the removed word is gone; the list row
   shows the right word count.
8. **Do:** **Edit details**: change the name and level, Save.
   **Expect:** the header and (after Back) the list row show the change.
9. **Do:** make a second activity with no words, **Publish**.
   **Expect:** confirm sheet: "Published activities can't be edited. To
   change one later, duplicate it." → Publish → warning toast
   **"Add at least one word before publishing"**; still Draft. Delete this
   draft: **Delete draft** → confirm → back on the list, gone.
10. **Do:** the first activity → **Publish** → Publish.
    **Expect:** status **Published**, toast; no add box, no time / ↑ ↓ / 🗑
    buttons, the lock note; buttons **Duplicate** and **Hide**; no Delete.
11. **Do:** **Hide**. **Expect:** status Hidden, it shows under the Hidden chip.
    **Unhide** → Published again.
12. **Do:** **Duplicate**.
    **Expect:** "<name> (copy)" opens as a **Draft** with the same words and
    times, toast "Copy made". Back → the original is unchanged and still
    Published.
13. *(Changed by Phase 5: teachers now have Activities too, see P5.)*

### P2.2 Follow-ups in the teacher app
1. **Delete session text.** Open any session → Delete.
   **Expect:** "This deletes the session. Your students' results stay in their
   progress." (After deleting, the student's page / Analytics still count those
   answers.)
2. **"Activity" label.** Nothing creates activity sessions until Phase 3. To
   see the label now (optional): make a throwaway session, then in the SQL
   Editor `update sessions set type = 'activity' where name = '<its name>';`
   **Expect:** Sessions list and Dashboard show **Activity**. Delete it after.
3. **Voice grades locked during a session.** Live session, one student with
   a device, one without an answer.
   - The student answers by voice.
     **Expect:** in Grade by hand that student shows a grey **🔒 Voice** label
     instead of ✓ / ✗ (also for a Review answer). The hint says voice grades
     can be changed after the session ends.
   - The student with no answer yet: ✓ / ✗ are there; tap ✓ → "graded by
     you", buttons stay. A word that ended with **No answer** keeps ✓ / ✗ too.
   - Finish the session → results → tap the student.
     **Expect:** ✓ / ✗ next to every word, voice answers included; changing
     one saves (TESTING P1.3 step 5 shows the saved original).
4. **Outbox drops a refused grade.** Live session; a student with **no answer
   yet** for the current word.
   - Phone in airplane mode (red "Offline" bar). Tap ✓ for that student.
     **Expect:** "1 change waiting".
   - While the phone is still offline, the student answers by voice on the
     device (the device has its own Wi-Fi).
   - Airplane mode off.
     **Expect:** within a few seconds a warning toast **"A grade wasn't saved ·
     Voice grades are locked until the session ends"**; the student's row goes
     back to the voice result (🔒 Voice); the waiting count goes to 0 and stays
     there (no retries). Admin → Logs: one `sync_dropped` entry.

---

## Branch feature/activities: Phase 3 (Activity sessions + answers card)

JS-only (reload a dev build, or a new preview APK). No database changes.
**Needs grade-answer v7 deployed** (TESTING P1.2) for tries, "locked" and
the latest-try playback; with v6 the card still works but tries stay at 0/1
and ▶ plays the word's saved recording.
Before: an admin has published an activity with at least 4 words, one of
them twice (e.g. CAT DOG SUN CAT), one 6+ letters (two chunks).

### P3.1 New Session → Activity
1. **Do:** Sessions → New. **Expect:** three modes stacked: Live Session,
   Timed Sequence, Activity.
2. **Do:** tap Activity. **Expect:** the published activities (name, level,
   word count, first 5 words, "+N more"); hidden and draft ones are not
   listed. Create is disabled until one is picked; picking one fills an
   empty name.
3. **Do:** Create. **Expect:** the setup screen shows
   "ACTIVITY · <NAME>" and the words in order, read-only (no Add Word, no
   times, no trash). Assign students like any session; Launch Session.
4. **Refusal (optional):** pick an activity, then (before tapping Create)
   have the admin Hide it. Create.
   **Expect:** toast "Couldn't start the activity · Only a published
   activity can be started"; no new empty session in the Sessions list.

### P3.2 Running an activity (2 students with devices)
1. **Launch. Expect:** preview pinned at the top; the card shows **1 / 4**
   and **CAT** big; both devices show CAT; "Displaying".
2. **Next** (nobody answered). **Expect:** 2 / 4 DOG on both devices. Tap
   Next again at once: ignored for 1.5 s (both buttons dimmed).
   SQL: `select word, student_id, graded_by from word_attempts where session_id = '<id>' order by attempted_at;`
   → two CAT rows, graded_by **skipped**.
3. **Previous** → 1 / 4 CAT again; a student answers "cat" by voice.
   **Expect:** that student's row: `Heard "cat" · Correct · 1 try`; SQL:
   their CAT row is now graded_by auto (the skipped row was replaced). The
   other student still shows Skipped (✓ / ✗ available).
4. **Repeated word:** go to word 4 (CAT again) and answer it.
   **Expect:** the answer lands on word 4, not word 1 (word 1 keeps its
   result).
5. **Long word:** on the 6+ letter word the preview shows "Chunk 1 of 2".
6. **Crash / reload:** on word 3, close the app from the recent-apps list
   (or reload the dev build) and open the session again.
   **Expect:** it comes back on **3 / 4** and the devices show that word again.
   SQL: `select current_index from sessions where id = '<id>';` → 2.
7. **Pause** (card or header). **Expect:** devices clear; Paused card says
   "Word 3 / 4 · Resume shows it again". **Resume** → the word is back on
   the devices.
8. **60 s safety:** leave a word up for 60 s.
   **Expect:** devices clear, safety toast, the card says "Cleared" with
   **Show word again** (puts it back up) — Next still works.
9. **Device reconnect:** turn one device off and on while a word is up.
   **Expect:** "back online · re-sent" toast; the device shows the word.
10. **End session** (on word 3, one student hasn't answered it) → confirm
    sheet names the word → End.
    **Expect:** finished view. SQL: word 3 has a **skipped** row for that
    student; word 4 (never shown) has **no rows**.

### P3.3 Answers card (Live, Timed and Activity)
1. In each mode, for the current word: a student who hasn't spoken shows
   **Waiting for an answer…**; after a wrong try `Heard "dog" · Wrong · 1 try`;
   after a second try the count goes to 2.
2. **▶** plays the latest try (say two different wrong words; ▶ plays the
   second). After the word is correct, answer once more (if the firmware
   allows): the row stays Correct, the count goes up, and ▶ plays that newest
   try.
3. The ✓ / ✗ rules are unchanged (🔒 Voice while the session runs).

---

## Branch feature/activities: Phase 4 (review screen + speech grading agreement)

JS-only app changes (reload / new preview APK). **Run migration 23
(`20261111120800_sessions_reviewed_at_agreement.sql`) before P4.2.**
Use a finished session with voice answers: some correct, some wrong, at least
one Review, one No answer (and, for an Activity, one Skipped), and a word
answered twice.

### P4.1 Review screen
1. **Do:** open the finished session. **Expect:** a **Review answers** card
   ("N answers need review · then tap Done reviewing"). Tap it.
2. **Expect:** it opens on **Needs review** (if any); chips show counts for
   Needs review / Wrong / All. Rows are grouped by word: student, result
   badge, `Voice · 2 tries · heard "dog"` (or Teacher / No answer / Skipped).
   **Wrong** includes No answer and Skipped. **All** shows every word; an
   Activity word that was never shown says "No answers".
3. **Do:** tap the word answered twice.
   **Expect:** Try 1 and Try 2, each with heard / result / "% sure" / time and
   a ▶ that plays that try. A row from before Phase 1 says "No tries saved"
   with the saved recording.
4. **Do:** ✗ on a voice **Correct** row.
   **Expect:** it turns Wrong, graded Teacher, and shows **"Re-graded by you
   (was: correct by voice)"**. ✓ again: still "was: correct by voice"
   (the first re-grade is kept). ✓ on a No answer row → "was: no answer".
   SQL: `select is_correct, graded_by, original_is_correct, original_graded_by, regraded_at from word_attempts where session_id = '<id>' and regraded_at is not null;`

### P4.2 Done reviewing + agreement (after migration 23)
1. **Expect (before):** a note at the top says to tap Done reviewing; no
   agreement shown. Admin panel: **SPEECH GRADING** card says "No reviewed
   sessions yet" (or the totals of other reviewed sessions).
2. **Do:** with a Review row left, tap **Done reviewing**.
   **Expect:** sheet "1 answer still needs review" → **Show them** switches to
   Needs review; **Done anyway** saves.
3. **Expect (after):** green card "REVIEWED <date>" + "Speech grading agreed
   with you on X of Y voice answers (Z%)", "N changed by you", "N still
   marked Review aren't counted". The finished session's link says
   "Reviewed <date>". Re-grading more rows updates the numbers.
4. **Check the numbers by hand** (SQL Editor):
   ```sql
   select count(*) filter (where (regraded_at is null and graded_by = 'auto' and not coalesce(needs_review, false))
                              or (regraded_at is not null and original_graded_by = 'auto')) as voice,
          count(*) filter (where (regraded_at is null and graded_by = 'auto' and not coalesce(needs_review, false))
                              or (regraded_at is not null and original_graded_by = 'auto' and is_correct = original_is_correct)) as agreed
   from word_attempts where session_id = '<id>';
   ```
   **Expect:** the same X (agreed) and Y (voice) as the card.
5. **Admin:** sign in as admin. **Expect:** the SPEECH GRADING card shows the
   same sentence over all reviewed sessions, "N reviewed sessions".
6. **Guard:** `update sessions set reviewed_at = now() where status <> 'finished';`
   in the SQL Editor → error `sessions_reviewed_only_finished` (rolls back).

## Branch feature/activities: Phase 5 (teachers make activities)

*(Partly replaced by Phase 6 / migration 25: teachers share their own
activities, admins only hide / unhide, and an admin's copy is no longer
shared. Use P6 for sharing, hiding and the admin screens; P5.2 steps 1–2 and
P5.3 still apply.)*

**Run migration 24 (`20261111120900_teacher_activities.sql`) first**, then
P1.1 again (59 rows). JS-only app changes (reload / new preview APK). You need
the admin, teacher **T1** and, if you have one, teacher **T2**.

### P5.1 Migration 24
1. **Before running:** the check at the top of the file
   (`select p.role, count(*) …`). **Expect:** only `admin` (or empty, for a
   deleted account).
2. **After:** `select shared, count(*) from public.activities group by 1;`
   **Expect:** every existing activity `true`. Then P1.1: 59 PASS.

### P5.2 Teacher → Activities (T1)
1. **Do:** Sessions tab → **Activities** (top right, next to New).
   **Expect:** tabs **Mine 0 / Shared N**; Mine has the status chips and
   **New Activity**; Shared lists the admin's published activities, no
   status chips, no New Activity.
2. **Do:** Mine → **New Activity**, add words, change a time, reorder,
   **Publish**. **Expect:** the same editor as the admin's (P2.1 steps 2–10).
   The details card says "Private: only you and admins see it"; the publish
   sheet ends "Only you (and admins) will see it."; toast "You can now run it
   from New Session › Activity."
3. **Do:** **Hide**, **Unhide**; make a second draft and **Delete draft**.
   **Expect:** all work; a published one has no Delete.
4. **Do:** Shared → open one. **Expect:** badge **Shared**, read-only words,
   "Shared activities can't be edited. Duplicate it to make your own copy.",
   only **Duplicate** (no Hide). **Duplicate** → "<name> (copy)" opens as
   **your Draft** (editable, Private); it's under Mine.
5. **T2 (if you have one):** Activities → T1's activity isn't in Mine or
   Shared; New Session › Activity doesn't list it.

### P5.3 New Session › Activity (T1)
1. **Expect:** your published activities first, tagged **Mine**, then the
   admin's, tagged **Shared**; no drafts or hidden ones.
   **Manage activities** opens Activities; publish something there, come back:
   it's in the list.
2. **Do:** start a session with your own activity. **Expect:** it runs like
   any Activity session (P3.2).

### P5.4 Admin
1. **Expect:** Activities list rows say **Made by you** or **Made by <teacher>**,
   and a teacher's own have a **Private** tag. A teacher's drafts and hidden
   ones are listed too.
2. **Do:** open T1's published activity. **Expect:** "Made by <T1> · Private:
   only its teacher and admins see it"; **Duplicate** and **Hide** both work.
   Duplicate → the copy is the admin's and **shared** (no Private tag), so
   teachers see it once it's published.
3. **Do:** open T1's draft. **Expect:** the admin can edit it (admins manage
   every activity).

## Branch feature/activities: Phase 6 (teachers own activities, admin oversees, maintenance mode)

Migrations 25 (`20261112120100_teacher_owned_activities.sql`) and 26
(`20261112120200_maintenance_mode.sql`) **are run** (12 Nov 2026). JS-only app
changes: reload a dev build, or a new preview APK
(`eas build --profile preview --platform android`). You need the admin,
teacher **T1** and teacher **T2** (both with a name on their profile), and
for P6.6 two phones (or a phone + the SQL Editor).

### P6.1 Database checks
1. **Do:** P1.1 (the whole `phase1_activities_checks.sql`).
   **Expect:** 74 rows PASS, `TOTAL · 74 passed, 0 failed` (one teacher only:
   66 passed, 8 skipped). It turns maintenance off inside the test and puts it
   back, so it works whatever the live setting is.
2. **Do (SQL):** `select * from app_settings;`
   **Expect:** one row, `maintenance` false (unless you turned it on).

### P6.2 Teacher T1: own activities
1. **Do:** Sessions → **Activities** → Mine → **New Activity**, add 3 words,
   **Publish**.
   **Expect:** the Publish sheet has a **Share with all teachers** switch,
   off. Leave it off → Publish. Toast "Published · … Share it with all
   teachers any time." Status **Published**, details say "Private: only you
   (and admins) see it". No Hide button (only **Duplicate**).
2. **Expect:** a **Share with all teachers** card with a switch, "Off: only
   you can run it."
3. **Do:** switch it on. **Expect:** toast "Shared with all teachers"; the
   card says "On: every teacher can run it and duplicate it."; Mine row tag
   **Shared**.
4. **Do:** a second draft, **Publish** with the switch **on**.
   **Expect:** toast "Published and shared"; tag Shared at once.
5. **Do:** a third draft → **Delete draft**. **Expect:** gone. A draft never
   shows a share switch (drafts are always private).

### P6.3 Teacher T2: other teachers' activities
1. **Do:** T2 → Activities → **Shared**.
   **Expect:** T1's shared activities as "<name> · by <T1's name>"; T1's
   private one isn't there.
2. **Do:** open one. **Expect:** badge **Shared**, "Shared by <T1> with every
   teacher", read-only words, only **Duplicate**.
3. **Do:** **Duplicate**. **Expect:** "<name> (copy)" opens as T2's **Draft**
   (editable), under Mine, "Private draft".
4. **Do:** New Session › Activity.
   **Expect:** T2's own published ones tagged **Mine**, T1's tagged
   **by <T1> · Shared**. Run one of T1's (P3.2 still applies).
5. **Expect (session screen):** the setup card, the activity card while
   running, the finished card and the Review screen show
   "<activity name> · by <T1>".
6. **Do:** T1 switches sharing **off** for that activity. T2 pulls to refresh.
   **Expect:** it's gone from Shared and from New Session › Activity. T2's
   session that already used it is unchanged (words, results, "· by <T1>").

### P6.4 Admin: overview + Hide / Unhide
1. **Do:** admin → **Activities**.
   **Expect:** every activity (drafts too), each "by <teacher> ·
   Shared/Private · <status>", chips All / Draft / Published / Hidden.
   **No New Activity** button.
2. **Do:** open a teacher's **draft**. **Expect:** read-only words, no edit,
   publish, duplicate or delete; note "A draft is private to its teacher."
3. **Do:** open T1's shared published activity → **Hide** → confirm sheet
   (says teachers won't see it and its teacher can't share or unhide it) →
   Hide. **Expect:** status Hidden, "Hidden by admin" card with the date.
4. **Expect (T1):** the activity shows **Hidden by admin** in Mine; opening
   it: brown "Hidden by admin" card, read-only, **no share switch, no
   Duplicate, no Unhide**.
5. **Expect (T2):** it's gone from Shared and New Session.
6. **Do:** admin → **Unhide** → confirm. **Expect:** back to Published and
   shared as before; T2 sees it again.
7. **Expect:** admin's activity screen has no Duplicate anywhere.

### P6.5 API checks (old app builds can't get around it)
Git Bash, tokens from section B6 (`$A` = T1, `$ADMIN`).
1. **Do:** admin tries to create an activity:
   ```bash
   curl -s -w ' HTTP %{http_code}\n' -X POST "$URL/rest/v1/activities" -H "apikey: $ANON" \
     -H "Authorization: Bearer $ADMIN" -H "Content-Type: application/json" -d '{"name":"X"}'
   ```
   **Expect:** HTTP 403, "row-level security".
2. **Do:** T1 tries to hide their own published activity:
   ```bash
   curl -s -X PATCH "$URL/rest/v1/activities?id=eq.<activity id>" -H "apikey: $ANON" \
     -H "Authorization: Bearer $A" -H "Content-Type: application/json" -d '{"status":"hidden"}'
   ```
   **Expect:** "Only an admin can hide or unhide an activity".

### P6.6 Maintenance mode
1. **Do:** admin panel → **MAINTENANCE MODE** card → switch on.
   **Expect:** sheet "Turn on maintenance mode?" with a message box. Type
   "Updating devices, back at 3 pm" → **Turn on**. Card turns brown: "On since
   <time> · by <admin>", the message, **Edit**.
2. **Expect (T1's phone, already open):** within a few seconds, without a
   reload, a brown **Maintenance mode** bar above the tab bar with the
   message. On every tab.
3. **Expect (T1, blocked):**
   - Sessions → **New** is grey; tapping it: toast "Maintenance mode is on".
   - A pending session: **Launch Session** grey, "Maintenance mode is on:
     sessions can't be started until it ends."
   - Activities: **New Activity** grey; opening a draft: "Maintenance mode"
     card, no add box, no time / ↑ ↓ / 🗑, Publish and Delete grey; a
     published one: share switch and Duplicate grey.
4. **Expect (T1, still works):** Dashboard, Students, Analytics, Word Bank,
   old sessions, results, Review (re-grade, Done reviewing) all open and work.
5. **Running session:** turn maintenance **off**, have T1 launch a Live or
   Activity session, turn it **on** again.
   **Expect:** T1 can still send words / Next / Previous, Pause, Resume, grade,
   and Finish. Device answers are still graded (grade-answer isn't blocked).
6. **Admin isn't blocked:** while on, admin hides / unhides an activity.
   **Expect:** works.
7. **Edit message:** admin → **Edit** → change text → Save.
   **Expect:** T1's bar shows the new text within a few seconds.
8. **Turn off:** admin switch → "Turn off maintenance mode?" → Turn off.
   **Expect:** T1's bar disappears; New / Launch / activity editing work again.
9. **Logs:** Admin → Logs.
   **Expect:** `maintenance_on` (warn, "Maintenance mode turned on by <admin>:
   Updating devices…") and `maintenance_off` (info). Editing only the message
   adds no log row.
10. **Old build / API (database enforces it):** with maintenance on:
    ```bash
    curl -s -w ' HTTP %{http_code}\n' -X POST "$URL/rest/v1/sessions" -H "apikey: $ANON" \
      -H "Authorization: Bearer $A" -H "Content-Type: application/json" \
      -d '{"teacher_id":"<T1 id>","name":"X"}'
    ```
    **Expect:** an error with code `DT002`, "Maintenance mode is on. New
    sessions can't be created until it ends." Nothing created.
11. **Emergency off (if no admin can sign in):** SQL Editor
    `update public.app_settings set maintenance = false;`
    **Expect:** the bar disappears on T1's phone; a `maintenance_off` log row
    with no user.

---

## Branch feature/reports-and-signup

Branch from `feature/activities` (f1917e5). One section per part: R1
reports + Today filter, R2 Live Session input, R3 Admin header, R4 admin /
teacher routing, R5 teacher sign-up, R6 shared Word Bank.

Automated checks (all passing on 24 Nov 2026): `cd mobile && npx tsc
--noEmit`, `npm run lint` (0 errors), `npx deno check` on grade-answer,
register-teacher, create-teacher and set-teacher-active, and
`cd supabase/tests/policy-check && npm run check` (170 checks, migrations
27–29 included).

### R1 Reports: PDF + CSV (needs the new APK: expo-print)
Migration 27 and grade-answer v8 **are in** (24 Nov 2026). Install the new
preview APK (`eas build --profile preview --platform android`). Use T1 with
students named like the study (`B01`, `B02`, `I01`, …) plus one other name
(e.g. `Ana`), and at least: one finished **Live**, one **Timed** and one
**Activity** session with a few tries, one No answer, one Skipped (Activity
Next), one answer still marked Review, one re-graded answer, and one session
marked **Done reviewing**. Have the SQL Editor open for the counts. To read
a PDF: share → Save to Drive / Files, open on a computer. CSV: open in Excel
or Google Sheets.

**R1.1 Analytics: Today chip**
1. **Do:** Analytics tab.
   **Expect:** chips **Today · This Week · This Month · All Time** (they wrap
   on a small phone, none cut off). Under them the exact range, e.g.
   "2026-11-24 00:00:00 to now (Asia/Manila)"; All Time: "All answers so far".
2. **Do:** tap **Today** after answering a few words today.
   **Expect:** only today's answers (since midnight, phone time = Manila).
   Compare with SQL:
   ```sql
   select count(*) from word_attempts
   where attempted_at >= date_trunc('day', now() at time zone 'Asia/Manila') at time zone 'Asia/Manila'
     and coalesce(needs_review, false) = false
     and student_id in (select id from students where teacher_id = '<T1 id>');
   ```
   = **Total Words**.
3. **Do:** This Week / This Month / All Time.
   **Expect:** same numbers as before this branch (rolling 7 days / rolling
   month / everything).
4. **Do (around midnight, optional):** answer a word at 23:58, check Today
   at 00:01. **Expect:** the 23:58 answer is no longer under Today.

**R1.2 Student report** (Students → B01)
1. **Expect:** a **STUDENT REPORT** block: chips Today / This Week / This
   Month / All Time (All Time selected), **Export PDF** and **Export CSV**.
2. **Do:** All Time → **Export PDF**.
   **Expect:** both buttons disable, "Preparing…" with a spinner and a hint
   line; then the share sheet with `dots-student-B01-all-<date>-<time>.pdf`.
3. **Expect (PDF, page 1):** title "Student report: B01", Period, exact
   date range, Generated (Manila time), Teacher (your title + name).
   Student table: Name / code, Group **Beginner**, Paired device (code or
   "none"), Class standing "Rank X of Y students with answers…", Sessions
   with answers.
4. **Expect (Metrics):** every row present: Answers, Scored answers,
   Correct, Accuracy, First-try correct, First-try accuracy, Average tries
   per word, Average tries until correct, Average / Fastest / Slowest
   response, Answers with a response time, No answer, No-answer rate,
   Skipped, Needs review, Re-graded answers, Speech grading agreement. Then
   **By word length** (3 letters / 5 letters / More than 5) and **By
   session type** (Live / Timed / Activity).
5. **Expect (matches the app):** Analytics → All Time → B01 card "c/t
   correct": **Correct** = c, **Scored answers** = t, **Accuracy** = the
   card's % (the PDF has one decimal). Class standing: B01's place when
   the Analytics cards are sorted by accuracy (ties: more answers first).
6. **Expect (answer tables):** a new page "Every answer and try, by
   session"; one block per session (heading, type, date start–end,
   activity + author, reviewed or not), each block on its own page.
   Columns: # · Word · Len · Hold · Answered / try time · Device · Heard ·
   Conf. · Result · Needs review · Tries · Resp. ms · Resp. s · Graded by ·
   Original (before re-grade) · Re-graded by / at · Late · Rec. saved.
   Under each answer, one grey "↳ try N" row per try with its own time,
   device, heard text, confidence, result, response time, late, recording.
   A table that runs over a page repeats its header row.
7. **Expect (values):** results use correct / wrong / review / no answer /
   skipped; the re-graded answer shows "wrong by voice" (or similar) in
   Original and "<your name> · <time>" in Re-graded; Device = the device
   code for tries after migration 27 (older ones backfilled; "—" when not
   recorded); Late yes / no / not recorded. **No file paths or links**
   anywhere (search the PDF for ".wav" / "answers/": nothing).
8. **Expect (count):** answer rows in the PDF =
   `select count(*) from word_attempts where student_id = '<B01 id>';`
   and try rows =
   `select count(*) from answer_attempts where student_id = '<B01 id>';`
   (tries of deleted sessions are gone; their answers show under "Session
   deleted" at the end).
9. **Expect:** page numbers "Page n of N" bottom right, a footer with the
   title and generation time bottom left, last page **Data dictionary**
   (every column, every metric explained).
10. **Do:** **Today** chip → Export PDF.
    **Expect:** only today's answers; the date range starts today 00:00.
    A student with nothing today: "No answers in this period.", not ranked.
11. **Do:** **Export CSV** (All Time).
    **Expect:** `dots-student-B01-all-….csv`; first row = column names
    (session_name … try_recording_saved, 44 columns; 45 if an older heard
    text column exists); one row per try, answer/session columns repeated;
    an answer with no try (No answer, Skipped, teacher grade) = one row
    with empty try_ columns. Rows =
    tries + answers without tries (SQL in R1.5).

**R1.3 Session report** (a finished session, and its Review screen)
1. **Expect:** the finished session screen has **SESSION REPORT** with
   Export PDF / Export CSV under "Review answers"; the Review screen has
   the same at the bottom.
2. **Do:** Export PDF (a reviewed Live or Timed session).
   **Expect:** Session details: Name, Type, Purpose, Status, Date, Created,
   Start time, End time, Duration (start to end), Activity ("not an
   activity session" or name · by author), Reviewed at, Words /
   participants. **Word list (in order)**: #, word, letters, length group,
   hold time, answers, correct.
3. **Expect:** **Participants: metrics for this session**: one row per
   assigned student (also those with no answers), every metric column,
   "Rank in session". **Group comparison**: Beginner / Intermediate / Other
   / All side by side (Ana under Other), every metric plus by length and
   type. **Speech grading agreement** = the Review screen's sentence.
4. **Expect:** then one page per student: every word of the session in
   order; their answer + tries, or "No answer row saved…" for a word they
   never got a row for.
5. **Expect (counts):** answer rows =
   `select count(*) from word_attempts where session_id = '<id>';`
   = the Review screen's **All** count.
6. **Do:** an Activity session → Export PDF.
   **Expect:** Type Activity, "<activity> · by <author>", hold times marked
   "not used: teacher-paced", Skipped rows present.
7. **Do:** a session **not** marked Done reviewing.
   **Expect:** the agreement says "Provisional: this session isn't marked
   Done reviewing yet."
8. **Do:** Export CSV. **Expect:** same columns as R1.2, only this session.

**R1.4 Analytics report** (Analytics tab)
1. **Expect:** "REPORT · ALL TIME" (changes with the chip) with Export PDF /
   Export CSV.
2. **Do:** All Time → Export PDF.
   **Expect:** Class overview (students, sessions in the period, answers,
   class accuracy as in the app **and** pooled, average response both
   ways), Metrics whole class, by word length, by session type; **Group
   comparison** page; **Every student's metrics** (rank, every metric, also
   students with no answers); every student by word length and session
   type; **Sessions in the period** (date, name, type, purpose, activity,
   start, end, duration, status, words, students, answers, accuracy,
   reviewed); then one page per student with answers: every answer + try,
   grouped by session.
3. **Expect (matches the app):** "Class accuracy (average of students…)" =
   Analytics **Class Accuracy**; "Answers (… scored)" scored number =
   **Total Words**; "Average response (average of students…)" = **Avg
   Response**.
4. **Do:** Today / This Week → Export PDF.
   **Expect:** the date range printed at the top is exactly that period;
   only answers in it; sessions created or started in it.
5. **Do:** Export CSV (All Time). **Expect:** rows = R1.5 total.

**R1.5 CSV row count (SQL)**
```sql
-- tries + answers that have no try = CSV rows for the whole class (All Time)
select (select count(*) from answer_attempts aa
          join word_attempts wa on wa.session_word_id = aa.session_word_id and wa.student_id = aa.student_id
          join students s on s.id = wa.student_id where s.teacher_id = '<T1 id>')
     + (select count(*) from word_attempts wa join students s on s.id = wa.student_id
          where s.teacher_id = '<T1 id>'
            and not exists (select 1 from answer_attempts aa
                            where aa.session_word_id = wa.session_word_id and aa.student_id = wa.student_id)) as csv_rows;
```
**Expect:** = the number of data rows in the All Time CSV (Excel row count
minus the header). Add `and wa.session_id = '<id>'` (both halves) for one
session, `and wa.student_id = '<id>'` for one student.

**R1.6 Errors, offline, old build**
1. **Do:** airplane mode → Export PDF.
   **Expect:** toast "Couldn't make the PDF · You're offline. Connect to the
   internet and try again." Buttons usable again.
2. **Do:** turn off Wi-Fi in the middle of a big export.
   **Expect:** toast "No connection to the server…", no crash.
3. **Do:** cancel the share sheet. **Expect:** back on the screen, nothing
   else happens; exporting again works.
4. **Do (old APK without expo-print):** Export PDF.
   **Expect:** toast "This app build can't make PDFs yet. Install the
   latest app build…". Export CSV still works (as text if expo-sharing is
   missing too).
5. **Do:** All Time with lots of data (500+ answers).
   **Expect:** finishes (may take some seconds); nothing cut off at 1,000
   rows (compare counts as above).

**R1.7 Privacy**
1. **Expect (every PDF and CSV):** students only by their stored name /
   code; no recording paths, URLs or ids; "Rec. saved" / `recording_saved`
   is only yes / no.

### R2 Live Session word input (JS only: reload a dev build)
Use the **smallest Android phone** you have, and one other phone if possible.
Start a Live Session with one student and launch it.
1. **Do:** look at the word input without touching it.
   **Expect:** thin grey border, light grey background.
2. **Do:** tap the input.
   **Expect:** the border turns thick navy and the box goes light blue; the
   text inside doesn't jump. The keyboard opens and the screen scrolls so the
   whole row (input, **Word Bank**, **Send**) sits just above the keyboard,
   fully visible. The braille preview stays pinned at the top.
3. **Do:** type `CAT`, tap **Send** with the keyboard still open.
   **Expect:** sent on the first tap (the tap isn't used up closing the
   keyboard).
4. **Do:** with the keyboard open, tap an empty area of the screen below the
   header (between cards, or on a card's plain text).
   **Expect:** the keyboard closes; the input goes back to the grey style;
   the empty space at the bottom disappears.
5. **Do:** tap the input, then close the keyboard with the Android **Back**
   button (the input may stay focused), then tap the input again.
   **Expect:** the keyboard opens and the row is scrolled above it again.
6. **Do:** scroll the list all the way down (with several words sent so the
   Words Sent card is long), then tap the input.
   **Expect:** the screen scrolls back so the row is above the keyboard.
7. **Do:** rotate the phone to landscape (if rotation is on) and repeat 2.
   **Expect:** the row is still above the keyboard (or as high as the screen
   allows).
8. **Do (iPhone, if you have one):** repeat 2–4.
   **Expect:** same behaviour; nothing hidden behind the keyboard.

### R3 Admin Panel header (JS only)
1. **Do:** log in as admin on a small phone (about 5", 360 dp wide or less).
   **Expect:** top row: **Admin Panel** / Braille D.O.T.S on the left,
   **Sign Out** (red) on the right. Second row: **Activities** and **Logs**,
   the same width, side by side. No label cut off ("Activi…"), even spacing,
   nothing touching the screen edges.
2. **Do:** tap each button near its edge.
   **Expect:** every button reacts (each is at least 44 px tall). Activities
   and Logs open their screens; Sign Out opens the "Sign Out?" sheet.
3. **Do:** Android Settings → Display → Font size **largest**, open the
   Admin Panel again.
   **Expect:** labels still complete; if they don't fit side by side,
   Activities and Logs each take a full row instead of truncating.
4. **Do:** a large phone or tablet (520 dp wide or more), or landscape.
   **Expect:** title on the left, Activities · Logs · Sign Out on one row on
   the right.

### R4 Admin never lands in the teacher screens (JS only)
You need the admin, teacher **T1**, and a spare teacher **T3** you can
deactivate. Phone online unless a step says otherwise.
1. **Do:** sign out everywhere. Admin: welcome → **Get Started** → sign in.
   **Expect:** Admin Panel.
2. **Do:** press Android **Back** on the Admin Panel.
   **Expect:** the app closes (goes to the home screen). The welcome screen
   is **not** shown.
3. **Do:** open the app again from the launcher.
   **Expect:** splash, then straight to the Admin Panel (no welcome, no
   teacher tabs, not even for a moment).
4. **Do (old bug path):** from the Admin Panel, use anything that brings
   back the welcome screen (on iPhone: swipe back from the left edge), then
   tap **Get Started**.
   **Expect:** back in the Admin Panel; never the teacher Dashboard.
5. **Do:** with a sheet open on the Admin Panel (e.g. Sign Out?), press
   **Back**.
   **Expect:** only the sheet closes; the app stays open.
6. **Do:** force-close the app, turn on **airplane mode**, open the app.
   **Expect:** the Admin Panel (maybe with offline errors in its lists).
   Not signed out, not the teacher screens. Turn airplane mode off.
7. **Do (API trick):** while signed in as admin on a dev build, open the
   teacher dashboard by deep link
   `npx uri-scheme open "brailledots:///dashboard" --android`
   (or any way into the teacher tabs).
   **Expect:** a blank screen for a moment, then the Admin Panel. The
   teacher tabs are never usable.
8. **Do (teacher unaffected):** sign out; T1 signs in.
   **Expect:** teacher Dashboard as before. All tabs, sessions, word bank
   work. Close and reopen the app: straight to the Dashboard. Airplane
   mode + reopen: still the Dashboard (not signed out).
9. **Do (T1, Back):** on the Dashboard (first tab, no sheet open) press
   Android **Back**.
   **Expect:** the app closes (home screen); no welcome screen, not even a
   flash. Reopen: straight to the Dashboard.
9a. **Do (T1, Back elsewhere):** open Students → a student; press Back.
   **Expect:** back to the Students list (normal). Press Back again on the
   Students list. **Expect:** the Dashboard (normal tab Back), the app stays
   open. Open a session from the Sessions tab, press Back: back to the
   session list. On the Dashboard, open any sheet / modal and press Back:
   only the sheet closes.
10. **Do (deactivated, saved login):** T3 signs in on the phone and closes
    the app. Admin (another phone) deactivates T3. Open the app on T3's
    phone.
    **Expect:** splash, then the **welcome screen**, signed out. Get Started
    → the sign-in form (empty); signing in as T3 is refused.
11. **Do (deactivated while inside):** T3 reactivated and signed in, on the
    Dashboard. Admin deactivates T3. On T3's phone switch tabs or pull to
    refresh, then close and reopen the app.
    **Expect:** at the latest on reopening: the welcome screen, signed out.
12. **Do (offline, deactivated):** T3 signed in, airplane mode, admin
    deactivates T3, reopen T3's app (still offline).
    **Expect:** T3 stays on the teacher screens offline (no profile check
    possible). As soon as the phone is online and the app is reopened,
    T3 is signed out (step 10). Reactivate T3 after the test.

### R5 Teacher self-registration with admin approval
Migration 28 (`20261124120200_profiles_pending_approval.sql`) **is run**
(24 Nov 2026). Deploy the three functions first (HANDOFF 2c), then reload a
dev build (JS only). Supabase → Authentication → "Allow new users to sign
up" must stay **off**: the app doesn't use it. Use a fresh email, e.g.
`newteacher1@example.com`.

**Register screen**
1. **Do:** welcome → Get Started → Sign in.
   **Expect:** under **Sign In**: "No account yet? **Create an account**".
2. **Do:** tap it.
   **Expect:** "Create an account", same look as Sign in: Full name, Email,
   Password (with Show), Confirm password, Title (optional), Institution
   (optional), **Create account**. "‹ Sign in" goes back.
3. **Do:** tap **Create account** with everything empty.
   **Expect:** red hints under Full name, Email, Password, Confirm; nothing
   sent.
4. **Do:** email `teacher@school` (no dot after @), leave the field.
   **Expect:** "Enter a valid email address…". Fix it to
   `newteacher1@example.com`.
5. **Do:** password `abc`, then `abcdefgh`, then `Abcdefg1`, then `Abcdef1!`.
   **Expect:** the bar under the field: Too short (red, 1 bar) → Weak (red,
   1) → Medium (amber, 2) → Strong (green, 3): the same bar as Admin →
   Reset Password.
6. **Do:** confirm `Abcdef1?` (different), leave the field.
   **Expect:** "The passwords don't match." Fix it: "Passwords match" (green).
7. **Do:** airplane mode → **Create account**.
   **Expect:** "You're offline…", nothing created. Airplane mode off.
8. **Do:** name `  Juan   Dela  Cruz  `, title `Teacher I`, institution your
   school → **Create account**.
   **Expect:** spinner, then "Account created · The admin needs to approve
   it before you can sign in." with the email, and **Back to Sign in**.

**Can't sign in yet**
9. **Do:** sign in as `newteacher1@example.com` with the right password.
   **Expect:** "Your account is waiting for admin approval or has been
   deactivated. Contact the admin." Still on Sign in.
10. **Do:** Create an account again with the **same email** in other case
    (`NewTeacher1@Example.com`).
    **Expect:** "An account with this email already exists. Sign in, or
    contact the admin." No second account.

**Admin**
11. **Do:** admin opens the Admin Panel (or is already on it).
    **Expect:** within a few seconds, no reload: counts **Active / Inactive
    / Pending / Total**, Pending 1, Inactive unchanged (the new account is
    **not** counted as Inactive), Total + 1. A **PENDING APPROVAL · 1**
    section at the top: "Juan Dela Cruz" (spaces cleaned), email,
    "Teacher I · <school>", "Signed up <date>", green **Approve**. Below it
    **TEACHERS** with everyone else. No Reject / Delete anywhere.
12. **Do (SQL):**
    `select role, is_active, pending_approval, full_name from profiles where email = 'newteacher1@example.com';`
    **Expect:** `teacher | false | true | Juan Dela Cruz`. Authentication →
    Users → that user: banned until about 100 years from now.
13. **Do:** tap the pending teacher's name.
    **Expect:** the options sheet; its last option says **Approve** (not
    Activate). Cancel.
14. **Do:** **Approve**.
    **Expect:** the same sheet style as Activate: green icon, "Approve
    Teacher?", name pill, "This teacher signed up in the app on <date>…",
    Cancel / Approve. Tap **Cancel**: nothing changes (leave pending).
15. **Do:** **Approve** → **Approve**.
    **Expect:** toast "Teacher approved"; the section disappears; the
    teacher is listed as **Active**; Pending 0, Active + 1. SQL from step
    12: `teacher | true | false`; not banned any more.
16. **Do:** sign in as `newteacher1@example.com`.
    **Expect:** the teacher Dashboard (empty class); works like any teacher.
17. **Do:** admin deactivates that teacher, then activates again.
    **Expect:** shown as **Inactive** (not Pending; `pending_approval`
    stays false); sign-in shows the "waiting for admin approval or
    deactivated" message; after activating, sign-in works.

**Add Teacher unchanged**
18. **Do:** admin → **Add Teacher**, a new teacher as before.
    **Expect:** "Account created"; Active at once (never Pending); signs in
    straight away. SQL: `pending_approval` false.

**API checks (Git Bash, section B6)**
19. **Do:** try to sign up as an active admin:
    ```bash
    curl -s -X POST "$URL/functions/v1/register-teacher" -H "apikey: $ANON" \
      -H "Authorization: Bearer $ANON" -H "Content-Type: application/json" \
      -d '{"full_name":"Evil Admin","email":"evil1@example.com","password":"Abcdef1!","role":"admin","is_active":true,"pending_approval":false}'
    ```
    **Expect:** `{"ok":true}`, but SQL shows `evil1@example.com` as
    `teacher | false | true`, banned; its sign-in is refused. (Leave it
    pending; nothing is deleted.)
20. **Do:** bad input, e.g.
    `-d '{"full_name":"X","email":"bad","password":"short"}'`
    **Expect:** HTTP 400 "Enter your full name."; fixing each field in turn:
    "Enter a valid email address.", "Password: at least 8 characters.". A
    300-character name: "Full name: at most 100 characters."
21. **Do:** an active teacher tries to change the flag directly:
    ```bash
    curl -s -X PATCH "$URL/rest/v1/profiles?id=eq.<T1 id>" -H "apikey: $ANON" \
      -H "Authorization: Bearer $A" -H "Content-Type: application/json" \
      -d '{"pending_approval":true}'
    ```
    **Expect:** "Only an admin can change approval status".
22. **Do:** Admin → **Logs**.
    **Expect:** a `teacher_signup` (info) row per sign-up, with the email.
    No `signup_profile_failed` / `signup_not_locked` errors.
23. **Do (rate limit, optional):** 21 sign-ups within one hour.
    **Expect:** the 21st: "Too many sign-ups right now…" (HTTP 429) and a
    `signup_rate_limited` warning in Logs.

### R6 Shared Word Bank (JS only)
Migration 29 (`20261124120300_word_library_shared_read.sql`) **is run**
(24 Nov 2026). Teachers **T1** and **T2** (both active). T1 adds `APPLE`,
T2 adds `BANANA` and also `CAT`; T1 also has `CAT` (or add it).
1. **Do:** T2 → Word Bank tab.
   **Expect:** chips **All n · Mine m** under the difficulty chips (All
   selected). `APPLE` is listed with a small **Shared** tag and **no
   trash button**. `BANANA` has a trash button and no tag. `CAT` appears
   **once**, as T2's own (trash, no tag). Count line "… · all teachers".
2. **Do:** tap **Mine**.
   **Expect:** only T2's words (`BANANA`, `CAT`); "… · added by you". A
   teacher with no words of their own: "You haven't added words yet".
3. **Do:** T2 deletes `CAT` (own) → Remove.
   **Expect:** toast "Removed from Word Bank"; `CAT` stays in the list but
   now with **Shared** (T1's copy) and no trash. The delete sheet says it's
   removed for every teacher.
4. **Do (API, Git Bash, B6):** T2 tries to delete T1's word:
   ```bash
   curl -s -X DELETE "$URL/rest/v1/word_library?word=eq.APPLE" -H "apikey: $ANON" \
     -H "Authorization: Bearer $B" -H "Prefer: return=representation"
   ```
   **Expect:** `[]`; `APPLE` still there for both teachers.
5. **Do:** T2 → Live Session → **Word Bank** (picker).
   **Expect:** search, then **All / Mine** chips; `APPLE` with **Shared**;
   tapping it sends it like any word. Mine hides it.
6. **Do:** T2 → a pending session → Add Word → **Word Bank** tab.
   **Expect:** All / Mine chips under the difficulty chips, `APPLE` with
   **Shared**, Add works (timer stepper too).
7. **Do:** T2 → Activities → a draft → **From Word Bank**.
   **Expect:** All / Mine chips; `APPLE` with **Shared**; tick it → Add →
   it's in the activity.
8. **Do ("Already in your Word Bank" = own words only):** T2 → Add Word →
   New Word → type `APPLE` with "Save to Word Bank" on → Add.
   **Expect:** **saved** to T2's own bank (not "already in your Word
   Bank": that's T1's copy). In the Word Bank tab `APPLE` now shows as T2's
   own (trash, no tag), still once. Type `BANANA` again → "Already in your
   Word Bank".
9. **Do:** T2 → Word Bank → **+ Add** → `BANANA`.
   **Expect:** "already in your word bank".
10. **Do:** T1 → Word Bank.
    **Expect:** T2's `BANANA` with **Shared**, no trash; T1's own words
    with trash.
11. **Do (admin):** admin opens an activity (read-only); nothing to pick.
    **Expect:** no change for admins (they never add words).
12. **Do (deactivated teacher):** deactivate T2 (admin), then SQL
    (run all four lines together):
    ```sql
    select set_config('request.jwt.claim.sub', '<T2 id>', false);
    set role authenticated;
    select word, teacher_id from word_library;
    reset role;
    ```
    **Expect:** only T2's own words and
    words with no owner. Reactivate T2.

### R7 Offline "Clear Display" reaches the device (JS only)
Fix for: Clear Display pressed with the phone offline during a running
session never reached the device after reconnecting. Now a failed clear is
sent again when the phone is back online (any session status), a word sent
after it cancels it, and words are still never re-sent. Unit tests:
`cd mobile && npm test`. One student with a paired, powered device.
1. **Do (A):** Live session → send a word (dots up) → phone Wi-Fi **off** →
   **Clear Display (Finish Word)** → Wi-Fi **on**.
   **Expect:** the screen goes back to the word input right away and a toast
   "You're offline — The device will be cleared when the phone reconnects
   (the device also clears itself after 60 seconds)". After Wi-Fi is back,
   the dots drop within a few seconds. Admin → Logs: `device_clear_resent`.
2. **Do (B):** same as 1, but wait **60 s** offline before Wi-Fi on.
   **Expect:** the dots drop at the firmware's 60 s cutoff; reconnecting
   doesn't raise anything.
3. **Do (C):** Wi-Fi off → Clear → Wi-Fi on → send a **new** word.
   **Expect:** the new word stays up (no late clear wipes it).
4. **Do:** Timed session → Wi-Fi off while a word is up → wait for the word
   to end (or tap pause) → Wi-Fi on.
   **Expect:** the dots drop after reconnecting; no word is sent by itself.
