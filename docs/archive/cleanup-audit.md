# Clearance cleanup: Phase A audit

Date: 22 Dec 2026 · Branch `chore/clearance-cleanup` (from `main` @ `6b4c0b9`)
Scope: audit only. This file is the only change. No secret values appear here; secrets are named by file and commit only.

---

## 0. Summary: act on these first

| # | Finding | Severity | Action (yours) |
|---|---|---|---|
| 0.1 | **Real classroom Wi-Fi name and password are in the public git history** (`github.com/ensungji/thesis-prototype` is **PUBLIC**). The password in the current local `firmware/include/secrets.h` **is the same one** that was committed, so the leaked password is still in use. HANDOFF.md lists "Wi-Fi password changed" as an open item. | Critical | Change the Wi-Fi password at the router, then update `secrets.h` and re-flash. Rewriting history is optional and is your decision. Changing the password is what actually fixes it. |
| 0.2 | The Supabase **anon** key and project URL are hard-coded in `firmware/src/main.cpp:200` (in 113 commits). The anon key is public by design, but **device secrets are not enforced**, so anyone with the key can act as a DOTS device. | High (known) | HANDOVER item. Enforce device secrets (see 6.3, H-2). |
| 0.3 | Commit author emails of all 4 contributors (`ensungji`, `rens`, `Fernandez00`, `raerae`) are personal addresses, not GitHub noreply, and they are public in the history. | Medium (privacy) | Your and your teammates' call. Fixing it means rewriting history, so it's flagged only. |
| 0.4 | Local files that must **not** go on the USB: 1 database dump, 18 `.bin` firmware files (they contain the Wi-Fi password), 4 `.m4a` voice clips in `C:\Dev`. | High | Mark KEEP-PRIVATE (section 9). Copy the USB from a fresh `git clone`, not from this folder. |
| 0.5 | No `CLAUDE.md` file exists. Claude Code is named in 3 docs, and **84 of 126 commits** carry a `Co-Authored-By: Claude` trailer. | Info | Decide with your adviser (section 5). |
| 0.6 | Tests: mobile **96/96 pass**, database policy checks **200/200 pass**, `pio run -e dots1` **SUCCESS** (flash 90.8% used). | OK | None. |

---

## 1. Branch

`chore/clearance-cleanup` was created from `main` (`6b4c0b9`, PR #11 merge). The working tree was clean.

---

## 2. Markdown files

Legend: **KEEP** (current) · **MERGE** (content goes into the new README or HANDOVER) · **ARCHIVE** (historical, move to `docs/archive/`) · **REMOVE** (duplicate or obsolete).

| File | Last change | Summary | Mark | Reason |
|---|---|---|---|---|
| `README.md` | 2026-05-07 | "Braille Trainer Prototype": tech stack, clone steps, branch workflow. Says firmware setup "will be added later". | **MERGE** (rewrite) | Seven months out of date: old name, no Supabase or firmware setup, no Edge Functions. Keep the useful parts (tech stack, branch and PR workflow) in the new README. |
| `mobile/README.md` | 2026-05-07 | Stock `create-expo-app` text ("Welcome to your Expo app 👋"). | **REMOVE** | Template boilerplate. Mobile setup moves into the main README (or a 10-line replacement that points to it). |
| `CHANGELOG.md` | 2026-10-10 | Keep-a-Changelog entries for 22 Sep to 5 Oct 2026 (Word Bank, navigation audit, Timed Sequence engine, concurrent login override). | **ARCHIVE** | Stopped in October and covers about a fifth of the project. Source for the development log. |
| `HANDOFF.md` | 2026-11-24 | Status as of 24 Nov: branches, migrations run, Edge Function versions, bug fixes B-01 to B-07, pin map, hardware faults, driver upgrade options, next steps, "Working with Claude Code". | **MERGE**, then **ARCHIVE** | Status table is obsolete (the branches it calls "not merged" are all merged into `main` now). Move these into HANDOVER: pin map (§3), PCB facts and hardware problems (§4), driver options (§5), "Later" items. Archive the rest. |
| `AUDIT.md` | 2026-10-21 | "Production Health Check" of firmware v6.11 + app + functions (12 Oct), 7 pillars, severity-ranked. | **ARCHIVE** | Historical. Fixed in PR #9. Carry the open items into HANDOVER: 0.2 Wi-Fi password, 3.4 device secrets, certificate checking, 6.2 EAS env. |
| `TESTING.md` | 2026-12-04 | 1,522-line hand-test checklist: audit fixes, `fix/bugs`, Activities P1 to P6, reports and sign-up. | **ARCHIVE** | A record of tests run through 4 Dec. Still useful as a regression script, so HANDOVER links to it. |
| `docs/answer-timing-plan.md` | 2026-12-14 | Design of answer timing (T1 to T11, C1 to C4), DB / firmware / function / app changes, build phases, reconnect-gap measurement. | **KEEP** (move to `docs/design/answer-timing.md`) | Only explanation of the timing architecture. Also MERGE the "Reconnect gap" section into HANDOVER. It contains a "Rules for Claude Code" section and an `@Azureconnect` byline (sections 4 and 5). |
| `docs/latency-test-cases.md` | 2026-12-12 | Pass criteria, related literature and the 14 latency test cases LT-01 to LT-14, results left blank. | **KEEP** | Current evaluation plan. Several tests are still to run (section 6). Has an `@Azureconnect` byline. |
| `docs/firmware-v8-bench-test.md` | 2026-12-12 | One-device bench test for rolling out v8.0 while the other stays on v7.9. | **ARCHIVE** | One-time rollout procedure. Still a good model for testing a future firmware change. |
| `docs/phase3a-phone-checklist.md` | 2026-12-13 | Phone checklists for Phase 3a (live timer), 3b (admin latency tools) and 3c (latency in reports). | **ARCHIVE** | One-time acceptance checklist. |
| `firmware/builds/FLASHING.md` | 2026-12-12 | Browser flashing guide (ESP Web Tool, FULL at 0x0, UPDATE at 0x10000), v7.9 rollback. | **KEEP** (move to `docs/FLASHING.md`, edit) | Still the easiest way to flash without PlatformIO. Remove the v7.9 rollout parts. Explain that the `.bin` files are not shipped and are made with `make_flash_files.py`. |
| `firmware/builds/Pinaskohan/FLASHING.md` | untracked | Copy of the file above (only the line endings differ). | **REMOVE** (local only) | Duplicate. Lives in a gitignored folder of `.bin` files (section 9). |
| `firmware/include/README`, `firmware/lib/README`, `firmware/test/README` | (not .md) | PlatformIO template text. | **REMOVE** | Boilerplate. Listed here because they show up in the folder map. |
| `docs/cleanup-audit.md` | this file | This audit. | **ARCHIVE** after Phase B | Working document. |

Only README.md and docs/HANDOVER.md stay at the top level.

---

## 3. Secrets scan (working tree + all 126 commits on all local and remote branches)

How it was done: `git grep` across every commit for JWTs, Groq `gsk_` keys, Supabase `sb_secret_` / `sb_publishable_` keys, `postgres://user:pass@` URLs, `WiFi.begin("…")`, `ssid/password = "…"` literals and device-secret literals, plus checks on every path that was ever committed. JWTs were decoded only far enough to read their `role` claim.

### 3.1 Found in git history

| What | Where | Commits | Status |
|---|---|---|---|
| **Wi-Fi SSID + password (real values)** | `firmware/src/main.cpp` (`#define WIFI_SSID` / `WIFI_PASS`) | 6 commits, `287068a` (2026-05-19) to `13acb6d` (2026-10-10) | Removed from the file in `d28b59e`, **still in history** |
| **Wi-Fi SSID + password (real values)** | `firmware/include/secrets.h` | added in `d28b59e` (2026-10-10), untracked in `fde1814` (2026-10-10) | **Still in history. The current local password is identical.** |
| Supabase **anon** key (`role: anon`, one key across the whole history) | `firmware/src/main.cpp:200` (`SUPABASE_KEY`) | 113 commits, including HEAD | Public by design. Risk depends on device secrets (H-2). |
| Same anon key | `firmware/src/main.cpp.bak` | `32c4980` (later deleted) | Same as above. |
| Supabase project URL | `firmware/src/main.cpp`, `AUDIT.md`, `TESTING.md`, `docs/firmware-v8-bench-test.md` | many | Not a secret. Fine to keep, or replace with `<project-ref>` in docs. |
| `supabase/.temp/cli-latest` | committed in `0b7a3c6`, removed in `7496d74` | 2 | CLI version string only. Harmless. |

### 3.2 Not found anywhere in history

- Supabase **service-role** key: none (no JWT with `role: service_role`, no `sb_secret_`).
- **Groq** API key: none.
- **Database password** / connection string: none.
- **Device secrets**: none. `firmware/secrets.ini.example` holds only a placeholder ("replace with … random characters"); `secrets.ini` does not exist.
- `.env` files: never committed.
- `.bin` firmware files: never committed.
- Database dumps / `backups/`: never committed.
- Test passwords in `TESTING.md` (lines 58, 383, 395, 1424, 1430): placeholders or throwaway values for requests that are meant to be refused. Not real logins.

### 3.3 Working tree, local only (gitignored, not in git)

| File | Contains | Notes |
|---|---|---|
| `firmware/include/secrets.h` | `WIFI_SSID`, `WIFI_PASS` | Gitignored. **Value equals the leaked one** (0.1). |
| `mobile/.env` | `EXPO_PUBLIC_SUPABASE_URL`, `EXPO_PUBLIC_SUPABASE_ANON_KEY` | Gitignored. Anon key only. |
| `supabase/.temp/` (`linked-project.json`, `pooler-url`, `project-ref`, …) | Supabase CLI link data | Gitignored. No password checked (not opened). |
| `firmware/builds/*.bin`, `firmware/builds/Pinaskohan/*.bin` (18 files) | Compiled firmware with the Wi-Fi password and anon key | Gitignored. KEEP-PRIVATE. |
| `backups/dots-before-mig30-20261211-2347.dump` | Full database dump (schema + data) | Gitignored. KEEP-PRIVATE. |

### 3.4 Other notes

- Remote branch `origin/Firmware` (1 commit, `71c579b`, 2026-10-27, "Update main.cpp", −141 lines) and `origin/feature/nativewind-config` (`99eeff4`, 2026-05-18) were never merged into `main`. Both were scanned and are clean. Delete them or note them in HANDOVER; your call.
- The firmware uses `setInsecure()` (no TLS certificate check) in 5 places (`main.cpp:1739, 2001, 2282, 2498, 2931`). Already a known "later" item (HANDOVER H-9).

---

## 4. Personal information

| Item | Where | Assessment | Suggested action |
|---|---|---|---|
| Commit author names + **personal emails** (4 people) | git history metadata | Public. | See 0.3. Needs a history rewrite, so flagged only. |
| `@Azureconnect` byline | `docs/answer-timing-plan.md:3`, `docs/latency-test-cases.md:3` | A personal handle. | Replace with "Braille D.O.T.S. team" (Phase B, if you agree). |
| GitHub username `ensungji` in repo URL | `README.md:59`, `HANDOFF.md:3` | Repo owner. Needed for the clone URL. | Keep. |
| Fictional learner names **Ana, Ben, Bea** | `TESTING.md` (about 40 lines), `supabase/tests/policy-check/stub.sql:157-158`, `run.mjs` (about 15 lines) | Made-up test personas, not real learners, but they **break the "code only" rule**. | Rename to codes (`B01`, `B02`, `B03`). TESTING.md is archived, so this applies to the policy-check stub (test-only; the migrations aren't touched). |
| Fictional teacher name "Juan Dela Cruz" | `TESTING.md:1370-1394` | Sample teacher name. Teachers may have names. | Fine. |
| **Add-student placeholder `"e.g. Juan dela Cruz"`** | `mobile/app/(teacher)/students/index.tsx:281` | **Invites teachers to type a learner's real name.** The `students.full_name` column holds whatever is typed. The latency logs already turn non-codes into `S-xxxxxx` (`supabase/functions/_shared/student-code.ts`), but reports, PDFs and CSVs show `full_name` as typed. | Change the placeholder to "e.g. B01" and the label to "Learner code" (small app change; needs a new APK). Also a HANDOVER item. |
| "Maria Santos", "Ms. Cruz", `your@email.com`, `teacher@email.com`, `name@school.edu.ph`, `*@example.com`, `a_b@x.com` | add-teacher / register / login placeholders, `lib/activities.ts` comments, TESTING.md, `register-teacher` comment | Generic sample values. | Fine. |
| Phone numbers | none found | n/a | n/a |
| Survey respondents | none found in the repo | n/a | n/a |
| **Voice recordings** | none in the repo. `C:\Dev\cat.m4a`, `dog.m4a`, `silence.m4a`, `spellcat.m4a` sit next to the repo | Recorded voices (whose isn't known). | KEEP-PRIVATE. Not on the USB. |
| Learner names / teacher logins / recordings in the **database dump** | `backups/…2347.dump` | Contains every table (profiles with teacher emails, students, attempts with audio paths). | KEEP-PRIVATE. |
| `Braille_DOTS_Test_Results.xlsx` | named in `HANDOFF.md:4`, **not in the repo or in `C:\Dev`** | Test results + bug list. May hold names. | **Phase B decision:** file lost; results are in Supabase and the thesis paper. |

No real learner name was found in any tracked file.

---

## 5. Mentions of Claude, Claude Code and AI tools (listed only, nothing changed)

| Where | What |
|---|---|
| `CLAUDE.md` | **Does not exist** anywhere in `C:\Dev`. No `.claude/` folder in the repo. |
| `HANDOFF.md:30` | "Audit (AUDIT.md), done with Claude Code in 5 phases, merged to `main`" |
| `HANDOFF.md:175-178` | Section "7. Working with Claude Code" (how to start a session, branch rules) |
| `docs/answer-timing-plan.md:232` | "The feature is built in three Claude Code runs…" |
| `docs/answer-timing-plan.md:242` | Section "### Rules for Claude Code" |
| Git commit messages | **84 of 126** commits (2026-10-19 to 2026-12-14) end with `Co-Authored-By: Claude …`. No commit subject names Claude. |
| Pull requests | None of the 11 PR descriptions mention Claude. |
| Not dev-tool mentions (for completeness) | `docs/latency-test-cases.md:29, 83`: "LLM" in a cited paper title. `supabase/functions/grade-answer/index.ts:375`: Groq's `…/openai/v1/…` endpoint path (the product's speech grading, not a dev tool). |

AUDIT.md, TESTING.md and the checklists don't name a tool, but they were produced in the same Claude Code sessions (per HANDOFF.md:30).

---

## 6. Proposed final layout, README outline, HANDOVER outline

### 6.1 Folder layout

```
thesis-prototype/
├── README.md                       ← new (6.2)
├── .gitignore
├── docs/
│   ├── HANDOVER.md                 ← new (6.3)
│   ├── FLASHING.md                 ← from firmware/builds/FLASHING.md, edited
│   ├── design/
│   │   └── answer-timing.md        ← from docs/answer-timing-plan.md
│   ├── testing/
│   │   └── latency-test-cases.md   ← from docs/
│   └── archive/
│       ├── DEVELOPMENT-LOG.md      ← new (section 8)
│       ├── AUDIT-2026-10.md
│       ├── CHANGELOG-2026-09-to-10.md
│       ├── HANDOFF-2026-11-24.md
│       ├── TESTING-checklist.md
│       ├── firmware-v8-bench-test.md
│       ├── phase3-phone-checklists.md
│       └── cleanup-audit.md
├── firmware/
│   ├── platformio.ini
│   ├── secrets.ini.example
│   ├── include/secrets.h.example   ← NEW: WIFI_SSID / WIFI_PASS placeholders (missing today)
│   ├── src/main.cpp, src/pintest.cpp
│   ├── make_flash_files.py
│   └── builds/                     ← gitignored (only a .gitkeep or README)
├── mobile/
│   ├── .env.example                ← NEW: EXPO_PUBLIC_SUPABASE_URL / _ANON_KEY (missing today)
│   ├── app/ components/ lib/ assets/ tests/
│   └── app.json, eas.json, package.json, …
└── supabase/
    ├── migrations/                 ← unchanged (including LATER_…sql.txt)
    ├── functions/
    └── tests/ (phase1_activities_checks.sql, policy-check/)
```

Removed locally (all gitignored, not in git): `mobile/app-example/` (Expo template), 12 `*.bak*` files in `mobile/`, `firmware/builds/Pinaskohan/`. Two template files to remove from git: `mobile/README.md` and the 3 PlatformIO READMEs. Template images `mobile/assets/images/react-logo*.png` and `partial-react-logo.png` look unused; Phase B will check before removing.

### 6.2 README.md outline

1. **Braille D.O.T.S.**: one-paragraph overview (what it is, who it's for, CIT-U CpE thesis), a photo of the device, status ("finished prototype, Dec 2026, firmware v8.0").
2. **How it works**: teacher sends a word → dots rise → learner reads and speaks → speech graded → result on device and app.
3. **Architecture**: diagram: ESP32 device ↔ Supabase (Realtime, Postgres + RLS, Edge Functions, Storage) ↔ Expo app; Groq whisper-large-v3 behind `grade-answer`. One table of Edge Functions (grade-answer, device-telemetry, register-device, create-teacher, register-teacher, reset-teacher-password, set-teacher-active).
4. **Hardware**: ESP32-WROOM-32, 74HC595 chain + ULN2803 drivers, solenoid cells, buttons (NEXT / BACK / ANSWER), mic (I2S), speaker; link to the pin map in HANDOVER.
5. **Repository map**: the folder tree from 6.1, one line per folder.
6. **Setup**
   - Prerequisites: Node 22, npm, PlatformIO (VS Code), Supabase CLI, EAS CLI, Git Bash on Windows.
   - Supabase: new project → run `supabase/migrations/` in order in the SQL Editor (skip `LATER_…sql.txt`) → create Storage buckets → deploy functions → set function secrets (`GROQ_API_KEY`, optional `REQUIRE_DEVICE_SECRET`) → Auth: turn off "Allow new users to sign up" → create the first admin.
   - Mobile: `cp .env.example .env`, `npm install`, `npx expo start`.
   - Firmware: `cp include/secrets.h.example include/secrets.h`, optional `secrets.ini`.
7. **Build and flash**
   - App APK: `eas build --profile preview --platform android` (with `EXPO_PUBLIC_*` set in the EAS environment).
   - Firmware: `pio run -e dots1 -t upload` (dots2, dots3). Wiring test: `pio run -e state1..state5 -t upload`.
   - Browser flashing: `python make_flash_files.py …` + link to `docs/FLASHING.md`.
8. **Tests**: `cd mobile && npm test`; `cd supabase/tests/policy-check && npm install && npm run check`; `phase1_activities_checks.sql`.
9. **Privacy**: learners by code only, recordings private (signed URLs), never commit `secrets.h`, `.env`, `secrets.ini` or `.bin` files.
10. **Known issues**: short list + link to HANDOVER.
11. **Team and acknowledgements**: names as you choose, adviser, CIT-U.

### 6.3 docs/HANDOVER.md outline (known issues and recommended fixes)

1. **State at handover**: firmware v8.0 (tags `v7.9`, `v8.0`), app build, migrations 01 to 33 in the repo (HANDOFF confirms 01-14 and 16-29 run, 15 covered by 21; **confirm 30-33 are run**; `LATER_…sql.txt` not run on purpose), deployed Edge Function versions (grade-answer v9, device-telemetry v1, …), three devices DOTS-0001 to 0003.
2. **Known issues and recommended fixes**

| ID | Issue | Source | Recommended fix |
|---|---|---|---|
| H-1 | **3-5 s reconnect gap after each answer.** The ESP32-WROOM-32 holds one TLS connection, so it leaves Realtime to upload, and words sent meanwhile are missed and re-sent by the app's safety net. Measured median 3.5 to 5.1 s (v7.x), 3.8 s (v8.0). Options A to C (piggyback, defer, background sound) save only 0.5 to 1 s; v8.1 was not built. | `docs/answer-timing-plan.md` "Reconnect gap" | Move to an **ESP32-WROVER (PSRAM)** so a second TLS connection can stay open during the upload; then reconsider option A. |
| H-2 | **Device secrets not enforced.** The `device_secrets` table is empty and `REQUIRE_DEVICE_SECRET` is unset, so any holder of the public anon key can call register-device / grade-answer / device-telemetry as a device. | `_shared/device-auth.ts`, migration `…121300_device_secrets.sql`, AUDIT 3.4 | Generate a secret per device in `secrets.ini`, store SHA-256s in `device_secrets`, set `REQUIRE_DEVICE_SECRET=true`, then review and run `LATER_20261019129000_lock_down_anon_device_access.sql.txt` (as a new migration). |
| H-3 | **Unused `super-processor` Edge Function** deployed on Supabase: an old copy of grade-answer **with no device-secret check**. It is not in the repo. | your note; not in repo | Delete it in the Supabase dashboard (Edge Functions). Not done by this audit. |
| H-4 | **Telemetry queue (32 items) drops timing records** in long send-only sessions: telemetry is sent only after an answer or in idle windows, so a long session with no answers fills the queue and the oldest command timings are dropped (`droppedCmd`). | `firmware/src/main.cpp:21-27, 533, 568, 2669` | Larger queue in PSRAM (WROVER), or persist to LittleFS; or send in a short idle window during sessions. |
| H-5 | **Latency tests not complete**: LT-02, LT-04, LT-06, LT-14 not run; LT-09 to LT-12 pending. | `docs/latency-test-cases.md` | Run them with Latency Test Mode (admin → Latency) and fill in Result and Pass/Fail. |
| H-6 | **Learner names possible**: the add-student form suggests a real name ("e.g. Juan dela Cruz") and reports show `full_name` as typed. | `students/index.tsx:281` | Change to "Learner code" / "e.g. B01"; optionally a DB check matching `^[A-Z]{1,4}[0-9]{1,3}$`. |
| H-7 | **Flash almost full**: 90.8% (1,190,217 / 1,310,720 bytes) on the default partition. | build output | Use a larger app partition (`huge_app.csv` or custom; no OTA anyway), or a 8 MB+ module. |
| H-8 | **Arduino core pinned to 2.0.17** (`espressif32 @ 7.0.1`): the legacy `driver/i2s.h` breaks on 3.x. | `platformio.ini:15` | Port the mic code to the new I2S driver before upgrading. |
| H-9 | **No TLS certificate check** (`setInsecure()` ×5). | `main.cpp`, HANDOFF "Later" | Pin the Supabase root CA with `setCACert`. |
| H-10 | **Heat budget off** since v7.9 (`HEAT_BUDGET_ENABLED 0`); only the 60 s per-word cutoff protects the coils. | `main.cpp:34-37, 689` | Re-enable once limits are tuned with a thermometer (TESTING.md 1.1). |
| H-11 | **Hardware (as of 21 Oct)**: weak dots when upright, cells 1-3 not responding (broken 595 chain jumper suspected), ESP32 power brownouts; ULN2803 driver upgrade options A/B/C. | HANDOFF §4-5 | **Question:** were these fixed before the defense? Record the final state. |
| H-12 | **Firmware wishlist**: setup-mode hold with warning, error-beep rate limit, setup password in `secrets.ini`, chunk navigation from v7.1b (don't flash v7.1b), unlimited retries. | HANDOFF §6b | Future work. |
| H-13 | Supabase Auth "Allow new users to sign up" must stay **off** (teacher sign-up goes through `register-teacher` with admin approval). | HANDOFF §1 | Check it in the dashboard at handover. |
| H-14 | Unmerged remote branches `origin/Firmware`, `origin/feature/nativewind-config`. | git | Delete, or note why they're kept. |

3. **Pin map and PCB facts**: from HANDOFF §3-4.
4. **How to run the tests**: same commands as README §8, plus where the hand-test checklists are archived.
5. **Accounts and secrets a new developer needs** (names only, never values): Supabase project owner, Groq API key, Expo/EAS account, Wi-Fi for `secrets.h`, device secrets.
6. **Rules that kept the project safe**: never edit a run migration (add a new one), review SQL before running, one branch + PR per change, learners by code only.

---

## 7. Test and build results

| Check | Command | Result |
|---|---|---|
| Mobile unit tests | `cd mobile && npm test` | **96 / 96 pass**, 0 fail, 0.44 s (12 test files) |
| Firmware build | `cd firmware && pio run -e dots1` | **SUCCESS** in 11.5 s. RAM 16.7% (54,756 / 327,680 B). **Flash 90.8%** (1,190,217 / 1,310,720 B). PlatformIO suggests upgrading to 6.2.0 (not done). |
| Database policy checks (extra) | `cd supabase/tests/policy-check && npm run check` | **200 PASS, 0 FAIL** ("all passed"). Runs every migration in in-memory PGlite. Never touches Supabase. |
| Not run | `npm run lint`, `tsc`, `phase1_activities_checks.sql` (needs the real DB), EAS build | Not requested. |

The build compiled the local `secrets.h` into `firmware/.pio/` (gitignored). No `.bin` was copied to `builds/`.

---

## 8. Plan for docs/archive/DEVELOPMENT-LOG.md

**Form:** one file, written in the past tense as a record from the previous developers ("We…"), dated entries in order. Each entry: what was built, decisions, problems and fixes, test results, and links to the commits / PRs and archived files. No secret values, learner codes only, no personal emails.

**Sources:** `git log` (126 commits, 11 PRs, tags v7.9 / v8.0), CHANGELOG.md, AUDIT.md, HANDOFF.md, TESTING.md, the firmware version notes at the top of `main.cpp` (v6 to v8.0), migration headers, docs/*.md, and the test-results spreadsheet if you supply it.

**Planned sections:**

| Period | Entry | Sources |
|---|---|---|
| May 2026 | Repo started: Expo SDK 54 + NativeWind, team workflow (PR #1), EAS build + Supabase link (PR #2), prototype screen (PR #3). | git, README |
| Jun 2026 | Firmware v6: Supabase Realtime instead of local link (PR #4); delete features (PR #5). | git, `main.cpp` notes |
| Jul 2026 | First QA round (PR #6). | git |
| 14-28 Sep 2026 | Word Bank and session UX, navigation audit, Realtime lifecycle, stability audit, Timed Sequence playback engine, solenoid safety. | CHANGELOG |
| 3-10 Oct 2026 | Concurrent-login override; Wi-Fi moved to `secrets.h` (the history leak is noted as a lesson, with no values). | CHANGELOG, git |
| 12-21 Oct 2026 | Production Health Check (firmware v6.11), fixes in 5 phases (PR #9): admin-only functions, RLS lock-down, firmware v7.2/7.3 heat budget and boot safety, offline queue, analytics in the DB. | AUDIT, TESTING A-S |
| 21-22 Oct 2026 | Hardware problems found (weak dots, cells 1-3, brownouts); pin map confirmed; driver options. Bug fixes B-01 to B-07, C1 to C3; latch to GPIO21, PUNCH/HOLD tuning. Migrations 14-15. | HANDOFF §2-5 |
| 7-12 Nov 2026 | Activities phases 1-6: teacher-owned word lists, every try saved, review screen + speech-grading agreement, maintenance mode. Migrations 16-26. | HANDOFF §2b, TESTING P1-P6 |
| 24 Nov 2026 | Reports (PDF/CSV), teacher self-registration with approval, shared Word Bank, grade-answer v8. Migrations 27-29. App test round: 22 pass, 2 partial, 15 waiting. | HANDOFF §2c, TESTING R |
| 11-13 Dec 2026 | Answer-timing plan; firmware v7.9 (heat budget off for 50-60 min classes) and v8.0 (timestamps, button counts, clock sync, telemetry, Latency Test Mode); tags. Phases 3a/3b/3c: live answer timer, admin latency tools, timing in reports. Migrations 30-33. Bench test. | answer-timing-plan, bench test, phase3 checklists, git |
| 14 Dec 2026 | Reconnect gap measured; v8.1 options A-C evaluated and rejected (PR #10). | answer-timing-plan |
| 15 Dec 2026 | Phase 3 merged (PR #11). Final state: v8.0, 96 unit tests, 200 policy checks. | git, this audit |
| Dec 2026 | Clearance cleanup and handover. | this audit |

**Closing sections:** "Decisions and why" (Supabase over a custom server, one TLS connection, heat budget off, no v8.1), "Lessons learned", and an index linking to every archived file.

**File moves (Phase B):** `git mv` the ARCHIVE files from section 2 into `docs/archive/` so their history follows them; update links in the kept docs.

---

## 9. Backups, dumps, exports, CSVs and recordings

Searched the repo and `C:\Dev` (skipping `node_modules`, `.pio`, `.git`) for dumps, backups, `.bak`, CSV/TSV/XLSX, PDF, audio/video, `.bin`, APK/AAB, ZIP and SQLite files.

| File(s) | Size | In git? | Contains | Mark |
|---|---|---|---|---|
| `backups/dots-before-mig30-20261211-2347.dump` | 1.1 MB | No (gitignored) | Full DB dump: teacher emails and profiles, students, attempts, audio paths | **KEEP-PRIVATE.** Not on the USB. Store encrypted or delete when no longer needed. |
| `firmware/builds/DOTS-000{1,2,3}_v{7.9,8.0}_{FULL,UPDATE}_*.bin` (12) | 1.1-1.3 MB each | No | Compiled firmware with the **Wi-Fi password** and anon key | **KEEP-PRIVATE.** Delete after flashing (FLASHING.md says so). |
| `firmware/builds/Pinaskohan/*.bin` (6) + `FLASHING.md` | 1.2 MB each | No | Same as above (copies) | **KEEP-PRIVATE**, then remove. |
| `firmware/builds/SHA256SUMS.txt` | 1.4 KB | No | Hashes of the `.bin` files | Remove with the `.bin` files. |
| `C:\Dev\cat.m4a`, `dog.m4a`, `silence.m4a`, `spellcat.m4a` | 54-139 KB | No (outside the repo) | **Voice recordings** (test clips) | **KEEP-PRIVATE.** Not on the USB. |
| `mobile/**/*.bak2…bak10` (12 files) | 3-165 KB | No (gitignored; `.bak2`-`.bak6` of `[id].tsx` were committed and later deleted) | Old copies of app source code. No secrets (scanned). | Remove locally. |
| `mobile/app-example/` | n/a | No | Expo template | Remove locally. |
| `supabase/.temp/` | small | No | Supabase CLI link data | Keep locally; never ship. |
| `Braille_DOTS_Test_Results.xlsx` | n/a | No, and **not found in `C:\Dev`** | Test results + bug list | **Phase B decision:** file lost; results are in Supabase and the thesis paper. |
| CSV / PDF exports (`dots-logs-*.csv`, `dots-student-*.csv`, session PDFs) | n/a | None found | (made on phones, shared from the app) | Look in the phones' Downloads / Drive; KEEP-PRIVATE if they hold learner data. |

**USB recommendation:** make the USB copy from a fresh `git clone` of `main` after Phase B (or `git archive`), not by copying `C:\Dev\thesis-prototype`. A clone can't contain any of the gitignored files above. Add a `secrets.h.example` and `.env.example` so the copy can be built.

---

## 10. Open questions for you

1. **Wi-Fi:** will you change the classroom Wi-Fi password? (Recommended before the repo is shown at the conference.) Do you want the history rewritten as well? That is a separate decision, and you said not to rewrite history unless you ask.
2. **Claude mentions** (section 5): keep, reword or remove the 3 doc mentions? Leave the 84 commit trailers as they are (changing them is a history rewrite)?
3. **Author emails** in history (0.3): accept as is?
4. **`Braille_DOTS_Test_Results.xlsx`**: where is it, and should its results go into the development log? **Answer (Phase B): file lost; results are in Supabase and the thesis paper.**
5. **Hardware status** (H-11): were cells 1-3 and the weak dots fixed before the defense?
6. **`super-processor`**: will you delete it in the Supabase dashboard? (This audit doesn't touch Supabase.)
7. **Learner-code UI fix** (H-6): do it in Phase B (needs a new APK) or only document it?
8. **Team names** for the README and the development log: which names, if any?
9. **Unmerged remote branches** `origin/Firmware` and `origin/feature/nativewind-config`: delete or keep?

---

## 11. Phase B: decisions and findings added

Decisions (from the team): Wi-Fi password changed at the router, history not rewritten; anon key documented as HANDOVER H-2, firmware unchanged; contributor emails left as is; Add Student placeholder changed to a learner code (`e.g. L01`, letters then digits so it matches the code rule in `student-code.ts`); Claude mentions left as they are; KEEP-PRIVATE files listed in the pull request, nothing outside the repo moved or deleted; `secrets.h.example` and `.env.example` added; flash usage noted in HANDOVER; the 21 October hardware faults were fixed before the defense and are recorded as a risk to check.

Found during Phase B and added to HANDOVER:
- **H-0:** the base tables (`profiles`, `students`, `sessions`, `word_attempts`, `devices`, `device_commands`, …) are not created by any migration, so the repository can't rebuild the database. Recommended: a schema-only dump as a baseline.
- **H-15:** `SHARE_KEY` (ESP-NOW Wi-Fi sharing) has a public default in `main.cpp`, and the local `secrets.h` doesn't override it, so a nearby ESP32 using the default can ask a device for the Wi-Fi password. Fix without code changes: set `SHARE_KEY` in `secrets.h` (now in `secrets.h.example`) and rebuild.
- **H-16:** the setup hotspot password (`SETUP_AP_PASS`) is fixed in the source.
