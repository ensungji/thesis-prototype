# Braille D.O.T.S.: Development log

A record of how the prototype was built, from May to December 2026, written by the original team for whoever continues it. Each entry says what we built, what we decided, what went wrong and how we fixed it, and how it was tested. Commit hashes and pull request numbers point into this repository's history; the original working documents are in this folder (index at the end).

Learners appear by code only. No passwords or keys are written here.

---

## May 2026: Project start and first prototype

- **7 May:** repository created as an Expo project with NativeWind. Team workflow (branches, pull requests, reviews) written into the README (PR #1).
- **18–19 May:** EAS build configured and the Supabase project linked (PR #2). First ESP32 firmware with Wi-Fi and a local WebSocket link, and a prototype app screen with a braille display and WebSocket client (PR #3, `287068a`, `4be1141`).
- **20–31 May:** prototype finished, then the device buttons, then the first real frontend screens and `lib/` files (`50fb1ba`).

**Lesson:** the first firmware had the classroom Wi-Fi name and password written in `main.cpp`. They stayed in the public history even after we moved them out in October (see 10 October and [HANDOVER §2](../HANDOVER.md#2-security-notes)).

## June–July 2026: Supabase Realtime and first QA

- **12 June:** firmware v6 replaced the local link with **Supabase Realtime**, so the app and the device no longer need to be on the same network (PR #4).
- **18 June:** delete actions in the app (PR #5).
- **8 July:** first QA round (PR #6).

## September 2026: Sessions, Word Bank and the Timed Sequence engine

Recorded in detail in [CHANGELOG-2026-09-to-10.md](CHANGELOG-2026-09-to-10.md).

- **14 September:** loading screen and manual (Live) sessions fixed; a routing problem remained.
- **22 September:** Word Bank and session UX improvements.
- **23 September:** navigation audit; Realtime subscriptions now follow the screen lifecycle (no duplicate listeners after navigating back).
- **24 September:** stability audit: a global error boundary, routing fixes, Realtime clean-up.
- **28 September:** **Timed Sequence** playback engine (each word held for its own duration, pause / resume). Pausing clears the dots so coils don't overheat while the teacher talks. Firmware v6.3: hold ANSWER to record with the INMP441 microphone, upload, auto-grade (`32c4980`).

Firmware v6.1 to v6.11 in this period added: a real kill switch and a 60 s per-word timeout, five cells on daisy-chained 74HC595s, voice answers, a memory fix (the Realtime socket pauses during upload), debounced buttons, and speaker sounds for words, recording, sessions, connection and pairing.

## October 2026: Voice grading, offline queue, production audit

- **3 October:** firmware integrated with the app (v6.11).
- **5 October:** concurrent-login override: a teacher signing in on a second phone is asked whether to take over, and the old phone is signed out through Realtime ([CHANGELOG](CHANGELOG-2026-09-to-10.md)).
- **10 October:** voice grading, sounds, the device pairing list, an offline banner and an **outbox** that queues changes made offline (`13acb6d`). The Wi-Fi credentials moved to the gitignored `firmware/include/secrets.h` (`d28b59e`, `fde1814`). Teacher fallback grading (✓ / ✗ during a Live session) and **system logs** (table, triggers, admin Logs screen).
- **12 October:** answer matching, outbox retries and offline guards fixed (`884923a`).
- **12–21 October: production health check.** We audited firmware v6.11, the whole app and the Edge Functions against seven pillars (firmware safety, Android lifecycle, security, real-time concurrency, offline, analytics, readiness). Findings were ranked critical / high / medium ([AUDIT-2026-10.md](AUDIT-2026-10.md)). The fixes went in five phases on `fix/audit` (PR #9, merged 20 October):
  - **Security:** password reset and teacher creation require an active admin; teachers can't make themselves admin, edit other classes' grades, play other classes' recordings, take other teachers' devices or delete shared words; new accounts are always teachers; deactivating a teacher bans the login. The `create-teacher` and `grade-answer` functions were added to the repository.
  - **Firmware v7.2 / v7.3:** per-coil heat budget, sound before pins, dots drop before an answer upload, coils controlled from the first moment of boot, Wi-Fi retry, answers tied to the word on display, optional per-device secret.
  - **App:** Timed Sequence keeps its remaining time on pause; Android Back asks before leaving a live session; the outbox no longer loses changes; analytics are computed in the database (no 1,000-row cap); devices move between a teacher's own students.
  - **Tests:** the [TESTING checklist](TESTING-checklist.md) (sections A to S) and the **policy check** harness, which runs every migration against a stand-in schema in in-memory Postgres. At the time: 14 migrations, 38 behaviour checks, all passing.
- **21 October: first full hardware test.** Problems found ([HANDOFF §4](HANDOFF-2026-11-24.md)): nothing moved (latch pin mismatch, fixed by moving the latch to GPIO21), dots rose only with the device upside down (the ULN2803 drops about 1.3 V), cells 1–3 dead (suspected broken jumper in the 595 chain), the ESP32's 3V3 pin reading 4.2 V on the 5 V supply (ESP32 moved to USB power), and coils getting hot in the old wiring test (fixed with a safe `pintest.cpp`). We compared driver replacements (TBD62083APG, MOSFET per coil, higher supply).
- **22 October: bug fixes B-01 to B-07** (shuffle that can't be saved, word time saved everywhere, Launch disabled until a session can start, Add Word flow, no 5 s wait on delete, Word Bank in Live sessions, missed words saved as "No answer"). Firmware: latch on GPIO21, longer punch and stronger hold, heat model by real power.

## November 2026: Activities, reports and teacher sign-up

- **7 November:** C1 to C3: admin logs exported as CSV, Timed Sequence student break 20 s, braille preview at the top of the live session. First handoff notes; preview builds use the EAS `preview` environment.
- **11–12 November: Activities** (migrations 16–26), recorded in [HANDOFF §2b](HANDOFF-2026-11-24.md):
  1. Database: `activities` and `activity_words` with an edit lock, `duplicate_activity`, session type `activity`, `start_activity_session`, `answer_attempts` (every try kept), tries and re-grade columns, and a **grading lock** (voice grades can't change while a session runs). grade-answer v7.
  2. Admin Activities screens; 3. Activity sessions (Previous / Next, skipped, pause, resume after a crash) and an answers card with the latest recording.
  4. Review screen after every session, "Done reviewing", and the **speech-grading agreement** figure (how often the speech grade matched the teacher's).
  5–6. Teachers make, own and share activities; the admin only oversees (read-only, hide / unhide) and can switch on **maintenance mode**.
  - Decisions kept: deleting a session keeps the learners' results; published activities can't be edited (duplicate instead); sessions copy the words at start, so past sessions never change.
  - Tests: Phase 1 SQL script 74/74; policy check 148.
- **24 November: reports and sign-up** (migrations 27–29), [HANDOFF §2c](HANDOFF-2026-11-24.md):
  - PDF and CSV reports per learner, per session and per period, with every try and a data dictionary.
  - Live Session input kept above the keyboard; admin header layout; admin routing (admins never land in the teacher screens).
  - **Teacher self-registration** through the new `register-teacher` function; new accounts wait for admin approval (`profiles.pending_approval`).
  - **Shared Word Bank**: teachers read every teacher's words, but change only their own.
  - grade-answer v8 saves the device and a "late" flag on every try. Policy check 170.
  - App test round at that point: 22 pass, 2 partial, 15 waiting for the full device. (The results spreadsheet was later lost; results are in Supabase and the thesis paper.)

## December 2026: Firmware v7.9 and v8.0, answer timing, latency evaluation

- **4 December: firmware v7.9** (`4140bcd`, tag `v7.9`), which collected the v7.4–v7.9 work: NEXT / BACK page through words longer than five letters, Realtime health checks with automatic re-join and restart, **Wi-Fi sharing between devices over ESP-NOW**, a loop watchdog and restart reasons, heat limits extended for 50–60 minute classes, and finally the heat-budget cooldown switched off (only the 60 s per-word cutoff stays). Fix: an offline Clear Display is re-sent when the phone reconnects.
- **11 December: answer-timing plan** ([answer-timing-plan.md](../answer-timing-plan.md)) and the latency test cases LT-01 to LT-14 with their literature ([latency-test-cases.md](../latency-test-cases.md)). Goal: timestamp every step of an answer (press T1 to result sound T11) and of a word (sent C1 to dots up C4), using ISO/IEC 25010 time behaviour as the frame.
- **11–12 December: Phase 1, backend** (migration 30, after a full database backup): timing tables, clock-sync records, button counts, latency test runs; grade-answer v9 and the new `device-telemetry` function. Migration 31: device clock offsets use the sample with the lowest round trip. Finding: the Supabase gateway buffers request bodies, so the server sees an upload only when it ends.
- **12–13 December: Phase 2, firmware v8.0** (tag `v8.0`): NTP and server clock sync, a press ID and timestamps for every answer, NEXT / BACK / ANSWER counters per word, command timing with Wi-Fi signal strength, a 32-item telemetry queue sent only when the Realtime connection is closed anyway, and **Latency Test Mode** (recorded clips streamed as if ANSWER were held; migration 32 adds the private `latency-clips` bucket). One build per device; browser flash files and [FLASHING.md](../FLASHING.md). Rolled out on one device first with a [bench test](firmware-v8-bench-test.md) while the other stayed on v7.9.
  - Fix the same day: long word lists in activity sheets and session setup.
- **13 December: Phase 3, app** ([phone checklists](phase3-phone-checklists.md)):
  - 3a: live answer timer on the answering learner's card, phone clock sync, and a **missed-word safety net** that re-sends a word to a device that was away.
  - 3b: admin latency tools: stats, test clips, Latency Test Mode runs on one or two devices (migration 33).
  - 3c: answer timing in teacher reports, with a "timing data still arriving" note. Test sessions never appear in learner data.
- **14 December: reconnect gap measured.** After each answer the device is away for about 2.8–4.9 s, because the ESP32-WROOM-32 can hold only one TLS connection and must leave Realtime to upload. The same gap existed in v7.x (median 3.5–5.1 s). We evaluated three firmware changes (v8.1) that would save only 0.5–1 s, and **decided not to build them**: we stay on v8.0 and report the gap as its own finding (PR #10). The real fix needs a board with PSRAM.
- **15 December:** Phase 3 merged into `main` (PR #11). Final state: firmware v8.0, 96 app unit tests, 200 policy checks.
- **22 December: clearance cleanup and handover.** [Audit](cleanup-audit.md) of the documents, secrets and personal data; documents reorganised; README, [HANDOVER](../HANDOVER.md) and this log written; Add Student now suggests a learner code; example files for `secrets.h` and `.env` added.

---

## Decisions and why

| Decision | Why |
|---|---|
| Supabase (Realtime, Postgres + RLS, Edge Functions) instead of our own server | One hosted backend for devices and phones, rules enforced in the database, no server to keep running |
| Devices talk to Supabase directly over Wi-Fi | The app doesn't need to be on the same network or stay open next to the device |
| Speech grading in an Edge Function (Groq whisper-large-v3) | The API key stays on the server; every try is saved with its transcript |
| Grading lock during a session; teacher grade wins | A late or repeated voice answer can't silently change a grade the teacher saw |
| Learners by code only; recordings in private buckets with signed URLs | Learners are minors; reports and logs must not identify them |
| Never edit a migration that has run; review SQL before running; back up first | The thesis data had to stay intact |
| One firmware build per device | The device code is compiled in; mixing files would swap two learners' words and answers |
| Heat budget off in v7.9 | It refused words after about a minute of drills in real classes; the 60 s per-word cutoff stays as the safety net |
| No v8.1 | Firmware-only fixes for the reconnect gap saved at most 1 s and would change tested firmware |

## Lessons learned

- Keep secrets out of the first commit: a password removed later stays in a public history.
- Keep the whole database schema in migrations from day one. Ours started after the first tables were made in the dashboard, so the repository can't rebuild the database by itself.
- Measure hardware with a shared ground, and test coils one at a time with safe timings.
- Roll out firmware on one device first, with the serial console open.
- Instrument before optimising: the timing data showed the reconnect gap was older than v8.0 and not caused by the new telemetry.

---

## Index of archived files

| File | Was | What it is |
|---|---|---|
| [AUDIT-2026-10.md](AUDIT-2026-10.md) | `AUDIT.md` | Production health check of firmware v6.11, the app and the functions (October 2026) |
| [CHANGELOG-2026-09-to-10.md](CHANGELOG-2026-09-to-10.md) | `CHANGELOG.md` | Detailed changes, 22 September to 5 October 2026 |
| [HANDOFF-2026-11-24.md](HANDOFF-2026-11-24.md) | `HANDOFF.md` | Status notes as of 24 November 2026: branches, migrations, decisions, pin map, hardware problems, driver options |
| [TESTING-checklist.md](TESTING-checklist.md) | `TESTING.md` | Hand-test checklist: audit fixes, bug fixes, Activities P1–P6, reports and sign-up |
| [firmware-v8-bench-test.md](firmware-v8-bench-test.md) | `docs/firmware-v8-bench-test.md` | One-device bench test for the v8.0 rollout |
| [phase3-phone-checklists.md](phase3-phone-checklists.md) | `docs/phase3a-phone-checklist.md` | Phone checklists for Phases 3a, 3b and 3c |
| [cleanup-audit.md](cleanup-audit.md) | `docs/cleanup-audit.md` | Clearance cleanup audit (December 2026) |

The archived files are kept as they were written; paths inside them refer to the old locations above. Still current and kept outside the archive: [../answer-timing-plan.md](../answer-timing-plan.md), [../latency-test-cases.md](../latency-test-cases.md) and [../FLASHING.md](../FLASHING.md) (moved from `firmware/builds/FLASHING.md`).
