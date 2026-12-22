# Braille D.O.T.S.: Handover

For the developer who continues this project. Read the [README](../README.md) first for setup, build and flash commands. This file covers what state everything is in, what is known to be wrong or fragile, and what we recommend doing about it.

Handover date: December 2026.

---

## 1. State at handover

| Area | State |
|---|---|
| Firmware | **v8.0** on all three devices (DOTS-0001, DOTS-0002, DOTS-0003). Git tags `v7.9` and `v8.0` mark the two last releases. |
| App | Android preview APK (`eas build --profile preview --platform android`). Rebuild it from `main` for any change. |
| Database | Every migration in `supabase/migrations/` has been run on the project except 15 (`20261022120200_word_attempts_graded_by_missed.sql`), whose change is covered by migration 21. `LATER_20261019129000_lock_down_anon_device_access.sql.txt` has **not** been run, on purpose (see H-2). The base tables that existed before migrations were kept are not in the repo (see H-0). |
| Edge Functions | All seven functions in `supabase/functions/` are deployed (grade-answer v9, device-telemetry v1). An old, unused function named `super-processor` is also deployed (see H-3). |
| Tests | Mobile unit tests 96/96 pass; policy check 200/200 pass; `pio run -e dots1` builds. |
| Test results | The original test-results spreadsheet (`Braille_DOTS_Test_Results.xlsx`) is lost. The results are in Supabase and in the thesis paper. |

---

## 2. Security notes

- **Wi-Fi password exposed in git history (not yet changed).** The classroom Wi-Fi name and password were committed in `firmware/src/main.cpp` (commits `287068a` to `13acb6d`, May to October 2026) and in `firmware/include/secrets.h` (commit `d28b59e`, removed again in `fde1814`). The repository is public, so the password is exposed. **It has not been changed yet**: the value in history still works. History was deliberately not rewritten. Recommended: change the password at the router, then put the new password and a custom 16-character `SHARE_KEY` in `secrets.h` (see `secrets.h.example`) and rebuild and flash every device. Without a custom `SHARE_KEY`, a nearby ESP32 using the public default can still get the new password (H-15). Keep Wi-Fi only in the gitignored `secrets.h`.
- **Wi-Fi sharing key (H-15).** When a device hands its Wi-Fi to another over ESP-NOW, it encrypts it with `SHARE_KEY`. The default in `main.cpp` is public. Every device must be built with its own `SHARE_KEY` in `secrets.h` (see `secrets.h.example`), or a nearby ESP32 using the public default can ask for the Wi-Fi password and read it.
- **Supabase anon key in the firmware source (H-2).** Intended, but only safe once device secrets are enforced.
- **Never commit** `secrets.h`, `secrets.ini`, `.env`, `.bin` files or database dumps. The `.bin` files contain the Wi-Fi password.

---

## 3. Known issues and recommended fixes

| ID | Issue | Where | Recommended fix |
|---|---|---|---|
| **H-0** | **The database can't be rebuilt from the repo.** The first tables (`profiles`, `students`, `sessions`, `session_words`, `session_students`, `word_attempts`, `word_library`, `devices`, `device_commands`, `device_events`, `letter_attempts`, `system_logs`), their Realtime settings and the `answers` bucket were made in the Supabase dashboard before migrations were kept. The migrations only change them. | `supabase/migrations/`, `supabase/tests/policy-check/stub.sql` (stand-in only) | Take a **schema-only** dump of the original project (`npx supabase db dump --schema-only`, no data) and add it as the first migration of a fresh project, or keep the original project. Never commit a dump with data. |
| **H-1** | **3–5 s reconnect gap after each answer.** The ESP32-WROOM-32 has memory for only one TLS connection, so the device leaves Realtime to upload the answer and reconnects after the result sound. A word sent in that time is missed and re-sent by the app's safety net when the device rejoins. Measured: median 3.5–5.1 s (v7.x), 3.8 s (v8.0). Firmware-only options (piggyback telemetry, defer telemetry, reconnect during the result sound) save at most 0.5–1 s, so v8.1 was not built. | [answer-timing-plan.md, "Reconnect gap"](answer-timing-plan.md#reconnect-gap-after-an-answer) | Move to an **ESP32-WROVER (with PSRAM)** so the Realtime connection can stay open during the upload. |
| **H-2** | **Device secrets are not enforced.** The Supabase anon key and host are hard-coded in `firmware/src/main.cpp` (`SUPABASE_KEY`, `SUPABASE_HOST`). The anon key is public by design, but `device_secrets` is empty and the function secret `REQUIRE_DEVICE_SECRET` is unset, so anyone with the key can call `register-device`, `grade-answer` and `device-telemetry` as a device. | `main.cpp`, `supabase/functions/_shared/device-auth.ts`, migration `20261019121300_device_secrets.sql`, `firmware/secrets.ini.example` | 1. One random 32+ character secret per device in `firmware/secrets.ini`, rebuild and flash. 2. Store each secret's SHA-256 in `device_secrets`. 3. Set `REQUIRE_DEVICE_SECRET=true`. 4. Review the `LATER_…sql.txt` file and run it as a new migration. |
| **H-3** | **Unused `super-processor` Edge Function is deployed.** It is an old copy of grade-answer with **no device-secret check**, and it is not in the repo. | Supabase dashboard → Edge Functions | Delete it in the dashboard. |
| **H-4** | **Telemetry queue drops timing records in long send-only sessions.** Timing data waits in a 32-item RAM queue and is sent only right after an answer or in an idle window (dots down, 8 s without a command, and no running session unless 10+ items wait). A long session with many words and few answers fills it, and the oldest command timings are dropped (answer timings are kept). device-telemetry v1 also ignores the batch's "dropped" counters. | `main.cpp` header notes and `droppedCmd`; `supabase/functions/device-telemetry/` | With PSRAM (H-1), a bigger queue; or keep it in LittleFS; and store the dropped counters (device-telemetry v2). |
| **H-5** | **Latency tests incomplete.** LT-02, LT-04, LT-06 and LT-14 were not run; LT-09 to LT-12 are pending. | [latency-test-cases.md](latency-test-cases.md) | Run them with Latency Test Mode (admin → Latency) and fill in Result and Pass/Fail. |
| **H-6** | **Learner names can still be typed.** The Add Student form now suggests a code (`e.g. L01`), but the field is labelled "Full name", `students.full_name` accepts any text, and reports, PDFs and CSVs show it as typed. Latency logs already show non-codes as `S-xxxxxx`. | `mobile/app/(teacher)/students/index.tsx`, `supabase/functions/_shared/student-code.ts` | Label the field "Learner code" and add a check that matches the code rule (`^[A-Z]{1,4}[0-9]{1,3}$`) in a new migration, after checking existing rows. |
| **H-7** | **Flash is 90.8% full** (1,190,217 of 1,310,720 bytes in the default partition table). There is little room for new firmware features. | `pio run -e dots1` output | A partition table with a bigger app partition (there is no OTA, so one app slot is enough; keep the `spiffs` partition the latency clips use), or a module with more flash. |
| **H-8** | **Arduino core pinned to 2.0.17** (`espressif32 @ 7.0.1`). The microphone and speaker use the legacy `driver/i2s.h`, which breaks on core 3.x. | `platformio.ini` | Port the I2S code to the new driver before upgrading the platform. |
| **H-9** | **No TLS certificate check** on the device's HTTPS / WSS connections (`setInsecure()`, 5 places). | `main.cpp` | Pin the root CA of the Supabase host with `setCACert()`. |
| **H-10** | **Heat budget is off** since v7.9 (`HEAT_BUDGET_ENABLED 0`) so 50–60 minute classes never refuse words. Only the 60 s per-word cutoff protects the coils. Heat is still logged (`[HEAT]` lines). | `main.cpp` | Measure coil temperature over a full class (thermometer or IR gun), then re-enable with tuned limits. |
| **H-11** | **Hardware is working but fragile** (see section 4). | device | Check before each use. |
| **H-12** | **Latency stats include warm-up samples.** In `get_latency_stats`, warm-up and test-answer commands still add C3 samples to `command_delivery_ms`. | migration `20261211120100_answer_timing.sql` | Filter them in a new migration that replaces the function. |
| **H-13** | **Supabase sign-ups must stay off.** Authentication → "Allow new users to sign up" must be off; teacher sign-up goes through `register-teacher` and admin approval. | Supabase dashboard | Check it when taking over the project. |
| **H-14** | **Two unmerged remote branches**: `origin/Firmware` (one commit, 27 Oct 2026, "Update main.cpp") and `origin/feature/nativewind-config` (18 May 2026). Neither is in `main`. | GitHub | Review and delete, or merge what is still useful. |
| **H-15** | **Public default Wi-Fi sharing key** (see section 2). | `main.cpp` (`SHARE_KEY`), `firmware/include/secrets.h.example` | Set `SHARE_KEY` in `secrets.h` for every build. Or turn sharing off (`WIFI_SHARING 0`). |
| **H-16** | **Setup hotspot password is fixed in the source** (`SETUP_AP_PASS`). While a device's setup page is open (up to 5 minutes), anyone who knows it can join and point the device at another network. | `main.cpp` | Move it to `secrets.h` with a per-site value. |
| **H-17** | **Firmware wishlist** from the hardware team: setup mode only after a ~10 s hold with a warning sound, rate-limit for error beeps, unlimited retries with dots dropping on a correct answer, and the chunk navigation from v7.1b (port it; **don't flash v7.1b**, it lacks the heat budget and boot safety). | archive/HANDOFF-2026-11-24.md §6 | Future work. |

---

## 4. Hardware

### Known risk: dots and cells 1–3

On 21 October 2026 the dots only rose with the device upside down (too weak upright), and cells 1–3 did not respond. Both were **fixed before the defense and work now, but are not guaranteed long-term**. Check them before every use:

- **Cells 1–3:** run the wiring test (`pio run -e state5 -t upload`) and confirm every dot of every cell rises. The 74HC595s are chained with **hand-soldered jumper wires** (Q7′ pin 9 → DS pin 14 between chips); a broken jumper stops every cell after it. Check continuity hop by hop with the power off.
- **Weak dots upright:** the ULN2803 drops about 1.3 V, so the coils get about 4.2 V of the 5.5 V supply. If dots get weak again, see "Driver upgrade options" below.
- **ESP32 power:** in October the ESP32 board's 3V3 pin read 4.2 V when it was powered from the 5 V supply. The ESP32 was run on USB only after that. Keep it on USB, and replace the board if that reading appears again.
- **Always measure with the ground shared** between the ESP32 and the solenoid supply; readings without it are meaningless.

### Pin map (confirmed)

| ESP32 | Goes to |
|---|---|
| GPIO23 | DATA → 595 #1 pin 14 (start of the chain) |
| GPIO18 | CLOCK → all 595s pin 11 |
| GPIO21 | LATCH → all 595s pin 12 |
| GPIO25 | OE → all 595s pin 13 (PWM, active low; a 10 kΩ pull-up to 3V3 is fine) |
| 3V3 | all 595s pins 16 + 10, with 0.1 µF to GND per chip |
| GND | 595 pin 8, ULN pin 9, supply GND (must be shared) |
| GPIO16 / 14 / 13 | NEXT / BACK / ANSWER buttons |
| GPIO32 / 33 / 35 | INMP441 microphone SCK / WS / SD (L/R tied to GND) |
| GPIO27 / 26 / 22 | I2S speaker amplifier BCLK / LRC / DIN |

Dots 1–6 = 595 outputs Q2–Q7 (pins 2–7) → ULN inputs 3–8 → ULN outputs 16–11. 5 cells × 6 solenoids = 30.

### PCB facts

- Single-sided board; the "top layer" connections are hand-soldered jumper wires.
- The 595 VCC/MR net is separate from the 5 V rail.
- The solenoid supply measures about 5.5 V (normal for that supply).

### Driver upgrade options (replacing the ULN2803)

Coil current is estimated at 200–250 mA (measure one coil's resistance to confirm).

| Option | Parts | Loss in driver | Coil gets (5.5 V supply) | Work |
|---|---|---|---|---|
| Now: ULN2803 | — | about 1.3 V | about 4.2 V | — |
| A. TBD62083APG (drop-in) | 1 per cell, DIP-18, same pinout (LCSC C114143). Not the TD62083APG without "B" | about 0.4–0.5 V | about 5.0 V | Swap chips. About 40% more push force, much cooler driver |
| B. AO3400A MOSFET per coil | AO3400A + Schottky (1N5819 / SS14) + 10 kΩ gate pull-down, × 30 | about 0.01 V | about 5.5 V | New PCB |
| C. Raise the supply | adjustable supply, or 9–12 V adapter + LM2596 buck at about 6.3 V | 1.3 V | about 5.0 V | Quick; keep the ESP32 on USB; don't exceed about 6.5 V |

After a driver upgrade the coils get full voltage, so `OE_HOLD` can go back toward 140 (less hold power, less heat); re-tune the heat limits (H-10). Not suitable: TPL7407L (needs 8.5 V+ on COM), TPIC6B595 (needs 5 V logic, 150 mA).

---

## 5. Running the tests

| What | Command | Notes |
|---|---|---|
| App unit tests | `cd mobile && npm test` | 96 tests, pure logic (timers, latency maths, word lists, WAV checks) |
| Migrations + RLS | `cd supabase/tests/policy-check && npm install && npm run check` | Runs a stand-in schema plus every migration in in-memory Postgres (PGlite), then 200 behaviour checks. Never touches a real database. |
| Activities checks | `supabase/tests/phase1_activities_checks.sql` | In the SQL Editor of a real project. |
| Firmware build | `cd firmware && pio run -e dots1` (and dots2, dots3) | |
| Hand tests | [archive/TESTING-checklist.md](archive/TESTING-checklist.md), [archive/phase3-phone-checklists.md](archive/phase3-phone-checklists.md), [archive/firmware-v8-bench-test.md](archive/firmware-v8-bench-test.md) | The checklists used during development; still useful as regression scripts. |

---

## 6. Accounts and secrets a new developer needs

Names only; get the values from the previous team or create your own.

| What | Where it is used |
|---|---|
| Supabase project (owner access) | dashboard, SQL Editor, function deploys |
| Supabase anon key + project URL | `mobile/.env`, EAS `preview` environment, `firmware/src/main.cpp` |
| Supabase service-role key | provided to Edge Functions by Supabase; never in the app or firmware |
| Groq API key | function secret `GROQ_API_KEY` |
| Expo / EAS account | app builds |
| Classroom Wi-Fi and a `SHARE_KEY` | `firmware/include/secrets.h` |
| Per-device secrets (once H-2 is done) | `firmware/secrets.ini`, hashes in `device_secrets` |

---

## 7. Rules that kept the project safe

- **Never edit a migration that has been run.** Add a new migration instead, review its SQL before running it, and run one file at a time in the SQL Editor.
- **Back up before a migration** (schema and data dump), and keep the dump out of the repo (`backups/` is gitignored).
- **One branch and one pull request per change**; `main` requires a pull request.
- **Learners by code only.** Recordings stay private and are played through signed URLs.
- **One firmware build per device** (`dots1`, `dots2`, `dots3`); never flash one device's file onto another.
- **Roll out firmware on one device first**, with the serial console open, before updating the others.

---

## 8. Where to find more

- [answer-timing-plan.md](answer-timing-plan.md): timestamps T1–T11 and C1–C4, database and firmware design, reconnect gap measurements
- [latency-test-cases.md](latency-test-cases.md): latency test cases, pass criteria and literature
- [archive/DEVELOPMENT-LOG.md](archive/DEVELOPMENT-LOG.md): what was built, when, and why
- [archive/](archive/): the original audit, handoff notes, changelog and test checklists
