# Braille D.O.T.S.

A tactile braille learning device with a teacher app, built as a Computer Engineering thesis prototype at Cebu Institute of Technology – University (CIT-U). Internal project name: Project Metkayina.

A teacher sends a word from a phone; the learner's device raises it as braille dots on five 6-dot cells; the learner reads it, holds ANSWER and says the word; the answer is graded by speech recognition, and the result plays on the device and appears in the teacher's app.

**Status (December 2026):** finished prototype. Firmware v8.0 on three devices (DOTS-0001 to DOTS-0003), Android teacher app, Supabase backend. Known issues and recommended next steps for a future developer are in [docs/HANDOVER.md](docs/HANDOVER.md).

---

## How it works

1. The teacher builds a session (Live, Timed Sequence or Activity) in the app and pairs each learner with a device.
2. The app writes a command to Supabase; the device receives it over Supabase Realtime and raises the dots.
3. The learner presses NEXT / BACK to page through long words and holds ANSWER to speak.
4. The device streams the recording to the `grade-answer` Edge Function, which sends it to Groq (`whisper-large-v3`), compares the transcript with the word and saves the result.
5. The device plays the result sound; the teacher sees it live, can override a grade, and later reviews sessions, analytics and PDF / CSV reports.

Learners are identified by **code only** (for example `L01`). Voice recordings are private: they sit in a private Storage bucket and are played through short-lived signed URLs by the learner's own teacher.

## Architecture

```
 ┌──────────────────────┐     Realtime (WebSocket, TLS)      ┌──────────────────────────────┐
 │  DOTS device (ESP32) │ ◀────────────────────────────────▶ │           Supabase           │
 │  5 braille cells     │  HTTPS: grade-answer,              │  Postgres + RLS, Realtime,   │
 │  mic, speaker,       │  device-telemetry,                 │  Auth, Storage, Edge Funcs   │
 │  NEXT / BACK / ANSWER│  register-device                   │                              │
 └──────────────────────┘                                    └──────────────┬───────────────┘
                                                                            │  ▲
                                         grade-answer → Groq whisper-large-v3│  │ supabase-js
                                                                            ▼  │ (Realtime + REST)
                                                             ┌──────────────────────────────┐
                                                             │ Teacher app (Expo, Android)  │
                                                             │ teachers and one admin       │
                                                             └──────────────────────────────┘
```

| Part | Technology |
|---|---|
| Device firmware | ESP32-WROOM-32 (`esp32dev`), PlatformIO, Arduino core 2.0.17 (`espressif32 @ 7.0.1`), WebSockets, ArduinoJson, WiFiManager |
| Teacher app | React Native, Expo SDK 54, Expo Router, TypeScript, Android |
| Backend | Supabase: Postgres with Row Level Security, Realtime, Auth, Storage, Edge Functions (Deno) |
| Speech grading | Groq `whisper-large-v3`, called only from `grade-answer` |

**Edge Functions** (`supabase/functions/`)

| Function | Called by | Purpose |
|---|---|---|
| `grade-answer` | device | Receives the recording, transcribes it, grades it, saves every try and the answer timing |
| `device-telemetry` | device | Stores timing data (press, release, upload, result sound, command timing) and button counts |
| `register-device` | device | Registers a device (and checks its secret when device secrets are enforced) |
| `create-teacher` | admin (app) | Admin creates a teacher account |
| `register-teacher` | app sign-up | Teacher self-registration; the account waits for admin approval |
| `set-teacher-active` | admin (app) | Activate, deactivate or approve a teacher |
| `reset-teacher-password` | admin (app) | Admin resets a teacher's password |

The design of the answer-timing and latency instrumentation is in [docs/answer-timing-plan.md](docs/answer-timing-plan.md).

## Hardware

| Part | Details |
|---|---|
| Controller | ESP32-WROOM-32 dev board, powered by USB |
| Braille cells | 5 cells × 6 solenoids = 30 dots |
| Dot drivers | 5 × 74HC595 shift registers (daisy-chained) → 5 × ULN2803 Darlington arrays → solenoids |
| Shift register pins | DATA GPIO23, CLOCK GPIO18, LATCH GPIO21, OE GPIO25 (PWM, active low) |
| Buttons | NEXT GPIO16, BACK GPIO14, ANSWER GPIO13 |
| Microphone | INMP441 (I2S): SCK GPIO32, WS GPIO33, SD GPIO35 |
| Speaker | I2S amplifier: BCLK GPIO27, LRC GPIO26, DIN GPIO22 |
| Solenoid supply | separate 5 V supply (measures about 5.5 V), ground shared with the ESP32 |

The full pin map, PCB notes and hardware risks are in [docs/HANDOVER.md](docs/HANDOVER.md#4-hardware).

## Repository map

```
thesis-prototype/
├── README.md                 this file
├── docs/
│   ├── HANDOVER.md           known issues, recommended fixes, hardware notes
│   ├── FLASHING.md           flashing a device from the browser
│   ├── answer-timing-plan.md answer timing and latency design (code comments point here)
│   ├── latency-test-cases.md latency test cases LT-01 to LT-14
│   └── archive/              development log and the original working documents
├── firmware/
│   ├── platformio.ini        envs dots1 / dots2 / dots3 (one per device), state1-5 (wiring test)
│   ├── src/main.cpp          device firmware (version notes at the top)
│   ├── src/pintest.cpp       safe coil-by-coil wiring test
│   ├── include/secrets.h.example   Wi-Fi and sharing key (copy to secrets.h)
│   ├── secrets.ini.example   optional per-device secrets (copy to secrets.ini)
│   └── make_flash_files.py   makes browser-flashable .bin files
├── mobile/
│   ├── app/                  screens (Expo Router): (teacher)/, admin/, login, register
│   ├── components/, lib/     UI components and app logic
│   ├── tests/                unit tests (node --test)
│   ├── .env.example          Supabase URL and anon key (copy to .env)
│   └── app.json, eas.json    Expo and EAS build settings
└── supabase/
    ├── migrations/           SQL migrations, in name order (see "Supabase setup")
    ├── functions/            Edge Functions (Deno)
    └── tests/                policy-check (in-memory Postgres) and phase1_activities_checks.sql
```

## Setup

### Prerequisites

- Git, Node.js 22 and npm
- VS Code with the PlatformIO extension (or the `pio` CLI)
- Supabase CLI (`npx supabase …` works without installing it)
- An Expo account and the EAS CLI (`npm install -g eas-cli`) for app builds
- On Windows, Git Bash for the shell commands below
- A Groq API key for speech grading

### Supabase

> [!IMPORTANT]
> The migrations in `supabase/migrations/` change an existing database: the first tables (`profiles`, `students`, `sessions`, `session_words`, `session_students`, `word_attempts`, `word_library`, `devices`, `device_commands`, `device_events`, `letter_attempts`, `system_logs`) and the `answers` Storage bucket were created in the Supabase dashboard before migrations were kept, so they are not in the repo. To set up a **new** project, first get a schema-only baseline from the original project (see [HANDOVER H-0](docs/HANDOVER.md#3-known-issues-and-recommended-fixes)). `supabase/tests/policy-check/stub.sql` shows the minimum those tables need, but it is a stand-in for tests, not the real schema.

On a project that has the base schema:

1. Run every `.sql` file in `supabase/migrations/` **in name order**, one at a time, in the SQL Editor. Review each one first. Do not run `LATER_20261019129000_lock_down_anon_device_access.sql.txt` until device secrets are enforced (HANDOVER H-2), and never use `supabase db push` while that file is in the folder.
2. Storage: the `answers` bucket must exist and be **private**. Migration `20261212120200_latency_clips_bucket.sql` creates the private `latency-clips` bucket.
3. Deploy the Edge Functions: `npx supabase functions deploy <name>` for each folder in `supabase/functions/` (except `_shared`). None of them needs `--no-verify-jwt`.
4. Set the function secrets: `npx supabase secrets set GROQ_API_KEY=…`. (`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are provided by Supabase. `REQUIRE_DEVICE_SECRET=true` only when device secrets are set up.)
5. Authentication → turn **off** "Allow new users to sign up". Teachers sign up through the app's `register-teacher` function and wait for admin approval.
6. Create the first admin: sign up a teacher, then in the SQL Editor `update public.profiles set role = 'admin' where email = '…';`

### Mobile app

```bash
cd mobile
cp .env.example .env        # fill in the project URL and the anon key
npm install
npx expo start              # needs a development build (expo-dev-client) on the phone
```

### Firmware

```bash
cd firmware
cp include/secrets.h.example include/secrets.h   # Wi-Fi, and your own SHARE_KEY
# optional, per-device secrets: cp secrets.ini.example secrets.ini
```

Then put the project's Supabase host and anon key in `SUPABASE_HOST` / `SUPABASE_KEY` in `src/main.cpp` if you use a different Supabase project (HANDOVER H-2 explains why these are in the source).

## Build and flash

**Android app (installable APK):**

```bash
cd mobile
eas build --profile preview --platform android
```

The `preview` profile uses the EAS `preview` environment: set `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_ANON_KEY` there first.

**Firmware (PlatformIO, device on USB):**

```bash
cd firmware
pio run -e dots1 -t upload     # DOTS-0001; use dots2 / dots3 for the other devices
pio device monitor             # serial console, 115200 baud
```

Each device has its own build environment because the device code is compiled in. Never upload one device's build to another device.

Wiring test (coils one at a time, safe timings): `pio run -e state1 -t upload` (states 1 to 5, see `src/pintest.cpp`).

**Flashing from a browser without PlatformIO:** make the `.bin` files with `make_flash_files.py`, then follow [docs/FLASHING.md](docs/FLASHING.md).

## Tests

```bash
cd mobile && npm test                                            # unit tests (96)
cd supabase/tests/policy-check && npm install && npm run check   # migrations + RLS checks in in-memory Postgres (200)
```

The policy check never touches a real database. `supabase/tests/phase1_activities_checks.sql` runs in the SQL Editor of a real project. Hand-test checklists used during development are in [docs/archive/](docs/archive/).

## Privacy and secrets

- Never commit `firmware/include/secrets.h`, `firmware/secrets.ini`, `mobile/.env`, `.bin` firmware files or database dumps. All of them are gitignored.
- The app uses only the Supabase **anon** key. The service-role key and the Groq key live only in Edge Function secrets.
- Learners are stored and reported by code only. Recordings stay in private buckets.

## Documentation

- [docs/HANDOVER.md](docs/HANDOVER.md): state at handover, known issues, recommended fixes, hardware notes
- [docs/answer-timing-plan.md](docs/answer-timing-plan.md): answer timing, latency instrumentation, reconnect gap
- [docs/latency-test-cases.md](docs/latency-test-cases.md): latency test cases and pass criteria
- [docs/FLASHING.md](docs/FLASHING.md): browser flashing
- [docs/archive/DEVELOPMENT-LOG.md](docs/archive/DEVELOPMENT-LOG.md): what was built, when, and why

## Team

Developed by the Braille D.O.T.S. thesis team, BS Computer Engineering, Cebu Institute of Technology – University, 2026.
