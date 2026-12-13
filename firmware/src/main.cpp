/*
 * ================================================================
 * BRAILLE D.O.T.S. — FIRMWARE v8.0 (Supabase Realtime + Voice)
 * File: src/main.cpp
 *
 * v8.0: answer timing and latency testing (docs/answer-timing-plan.md).
 *       Needs grade-answer v9 and device-telemetry v1 (migrations 30-32).
 *       Coils, buttons, recording, sounds, Wi-Fi and the heat settings are
 *       exactly as in v7.9 (HEAT_BUDGET_ENABLED 0, 60 s per-word cutoff ON).
 *       - clock: NTP (pool.ntp.org, time.google.com), started after Wi-Fi
 *         without waiting; if NTP never answers, the clock is set from the
 *         server's time. No clock = times sent as null (clock_synced false).
 *       - every answer gets a press_id (UUID) and its press time (T1): in the
 *         "answering" message to the app and as x-press-id / x-press-at
 *         headers to grade-answer. Release (T4), end of upload (T5) and the
 *         result sound (T11) go to device-telemetry afterwards.
 *       - NEXT / BACK / ANSWER counters per session word (button_counts)
 *       - command timing: when a word arrives (C3) and when its last dot is
 *         up (C4), with Wi-Fi signal (RSSI) and the number of DOTS devices
 *         online
 *       - telemetry is queued in RAM (32 items) and sent only while the
 *         Realtime connection is closed anyway: right after an answer (on
 *         the same connection, or a new one if the server closed it), or in
 *         an idle window: no dots up, no command for 8 s, and no session
 *         running (paused / finished / none since boot) unless 10+ items
 *         wait. Never while recording, never while dots are up. A full
 *         queue drops its oldest command timing, never answer timing.
 *       - clock sync with the server (3 samples, NTP-style) at boot, when
 *         the pairing changes (before a latency test) and every hour
 *       - latency_test_answer (admin only): downloads a test clip once from
 *         the latency-clips bucket (signed URL), keeps up to 8 in LittleFS,
 *         and streams it to grade-answer at real-time speed, as if ANSWER
 *         were held. T1 = streaming starts.
 * v7.9: - heat-budget cooldown turned OFF (HEAT_BUDGET_ENABLED 0): words are
 *         never refused and dots never drop for "cooling down". Heat is still
 *         logged ([HEAT] lines). The 60 s per-word safety timer stays ON.
 *         Set HEAT_BUDGET_ENABLED 1 to bring the cooldown back.
 * v7.8: - heat limits extended for 50-60 min classes (they were a safe guess
 *         that refused words after ~1 min of an alphabet drill on one cell):
 *         budget 600 s (~13 min of a dot held up nonstop at 76%), coils cool
 *         as fast as they heat, words come back after ~2 min of cooling, a
 *         word needs 10 s of budget left. A dot up less than ~57% of the time
 *         never reaches the limit. Check the solenoids by touch the first
 *         few times (see HEAT_LIMIT_MS).
 *       - the LED blinks while the device is cooling down
 * v7.7: - loop watchdog: if the main loop is stuck for 30 s (buttons and
 *         words dead), the device restarts by itself, and the monitor prints
 *         where it was stuck (decoded by the esp32_exception_decoder filter)
 *       - at boot the monitor says why the last restart happened
 * v7.6: - Wi-Fi sharing over ESP-NOW: a device with no working network asks
 *         nearby DOTS devices for theirs before opening the setup page. A
 *         connected device answers with its Wi-Fi name + password, encrypted
 *         with SHARE_KEY (put your own 16 characters in include/secrets.h,
 *         the same on every device). Set up one device, the rest follow.
 * v7.5: - realtime health: the commands channel join is checked (and retried
 *         if refused or unanswered), Supabase subscription errors trigger a
 *         re-join, and a heartbeat with no reply forces a reconnect. A device
 *         that can't reach Realtime for 60 s (or runs low on memory for
 *         secure connections) restarts itself while no word is up.
 *       - failed reconnects retry every 5 s instead of every 1 s, so the
 *         buttons aren't blocked by back-to-back connection attempts
 *       - an ANSWER press while the device is busy is no longer silent: if
 *         it's still held it starts recording; a quick tap gets a "hold the
 *         button" beep
 *       - longer, clearer "listening" / "got it" beeps
 *       - [MEM] line every 60 s (free memory, largest block)
 * v7.4: - NEXT / BACK page through words longer than 5 letters on the
 *         device (ported from the v7.1b branch). At either end the same part
 *         is raised again with an "edge" beep. Paging goes through the heat
 *         budget and does NOT restart the 60 s safety timer.
 *       - the dots stay up while the student answers. After grading:
 *         correct → dots drop (coils rest); wrong / review / upload error →
 *         dots stay up so the student can try again; no_word or a late
 *         answer (the teacher already moved on) → dots drop.
 *       - the heat budget and the 60 s timer keep running during an answer
 *       - all 3 buttons wired to GND (as in v7.1b)
 *       - more power: PUNCH_MS 400 (was 250), OE_HOLD 60 = about 76% hold (lowered from 88% for less heat)
 *       - mashing NEXT/BACK: no server message per press (it flooded Realtime
 *         and froze the buttons while reconnecting); at either end the part is
 *         only re-raised if it has been up 2 s
 *       - louder "wrong" sound (3 falling tones; the old 150 Hz buzz was
 *         too low for the speaker)
 *       - a word that would hit the heat limit within 15 s is refused (error
 *         sound, cooldown) instead of rising and dropping half a second later
 * v7.3: per-device secret (AUDIT 3.4), only when built with DEVICE_SECRET
 *       (firmware/secrets.ini): registers through the register-device
 *       function and sends x-device-secret with every answer
 *       - latch on GPIO21; longer punch, stronger hold
 *       - heat budget: hold time counts at the hold power (from OE_HOLD),
 *         and coils cool slower than they heat (COOL_RATE 0.5)
 * v7.2: production-audit fixes
 *       - per-coil heat budget across words; forced cooldown when used up
 *       - "new word" sound plays BEFORE the pins go up (no long full power)
 *       - display drops before an answer upload (can't hear the app then)
 *       - coils controlled from the very first lines of setup()
 *       - answers carry the word they answer (&sw=<session_word_id>)
 *       - full message logging only with DEBUG_LOG
 * v7.1: "alive" signal every 3 s → the app notices a power cut in ~10 s
 *       (instead of waiting 30–60 s for the server to time out)
 * v7.0: - answers up to 15 s: audio is streamed to the server WHILE the
 *         student speaks (no more 2 s RAM limit)
 *       - Wi-Fi setup page: if no known Wi-Fi works (or NEXT+BACK are held
 *         at power-on), the device opens hotspot "DOTS-000X-SETUP" where the
 *         teacher picks the classroom Wi-Fi. Saved on the device, no reflash.
 *       - never freezes on Wi-Fi failure; restarts itself if Wi-Fi is lost
 *         for 2 minutes
 *       - presence: tells the app it's online + what it's showing, so the
 *         app can mark it offline and re-send the word after a power cut
 *       - coils drop to hold power before recording
 * v6.11: pairing sounds (paired / unpaired); connection sounds now optional
 * v6.10: connection sounds (disconnected / reconnected)
 * v6.9: session sounds (started, paused, resumed, finished)
 * v6.8: speaker feedback sounds (ready, new word, rec on/off,
 *       correct, wrong, review, error) on MAX98357A / I2S1
 * v6.7: per-button wiring (ANSWER → GND, NEXT/BACK → 3.3V)
 * v6.6: debounced buttons (noise on the button lines was firing fake presses)
 * v6.5: buttons wired to 3.3V → internal pull-down (pressed = HIGH);
 *       mic reads RIGHT slot (INMP441 L/R=GND quirk)
 * v6.4: voice answer memory fix — realtime socket is paused during
 *       the answer upload (ESP32 can't hold 2 TLS connections + audio)
 * v6.3: hold ANSWER → record (INMP441) → upload → auto-grade
 * v6.2: 5 cells (5x 74HC595 daisy-chained), buttons NEXT=16 BACK=14 ANSWER=13
 * v6.1: safety fixes (real kill-switch, 60s firmware timeout,
 *       coils off on disconnect), postgres_changes subscription
 *
 * Commands arrive via: INSERT into device_commands
 *   row.device_id          = this device's UUID
 *   row.payload.chunk      = "HELLO" (up to 5 letters) or "" (kill-switch)
 *
 * Libraries: WebSockets, ArduinoJson, WiFiManager (see platformio.ini)
 * ================================================================
 */

#if __has_include("secrets.h")
#include "secrets.h" // optional default Wi-Fi (not on GitHub)
#endif
#include <Arduino.h>
#include <WiFi.h>
#include <WiFiManager.h>
#include <esp_now.h>   // v7.6: Wi-Fi sharing between DOTS devices
#include <esp_wifi.h>
#include <mbedtls/aes.h>
#include <esp_task_wdt.h> // v7.7: loop watchdog
#include <WiFiClientSecure.h>
#include <WebSocketsClient.h>
#include <ArduinoJson.h>
#include <HTTPClient.h>
#include <driver/i2s.h>
#include <LittleFS.h>  // v8.0: latency test clips (the existing "spiffs" partition)
#include <time.h>      // v8.0: clock
#include <sys/time.h>
#include <esp_sntp.h>

// ── Microphone (INMP441 on I2S0) ──────────────────────────────
#define MIC_PORT I2S_NUM_0
#define MIC_SCK 32
#define MIC_WS 33
#define MIC_SD 35
#define MIC_CHANNEL I2S_CHANNEL_FMT_ONLY_RIGHT // L/R tied to GND (ESP32 quirk: data lands in the RIGHT slot)
#define MIC_SHIFT 14                           // 32-bit mic sample → 16-bit. Lower = louder (13 = 2x louder)
#define SAMPLE_RATE 16000                      // what Whisper expects
#define MAX_ANSWER_SEC 15                      // longest answer (streamed while recording)
#define RING_SEC 2                             // RAM buffer that covers the connection set-up (64 KB)
#define MIN_REC_MS 300                         // shorter presses are ignored
#define STREAM_ANSWERS 1                       // 1 = stream (long answers). 0 = old way (2 s max)

// ── Speaker (MAX98357A on I2S1) ───────────────────────────────
#define SPK_PORT I2S_NUM_1
#define SPK_BCLK 27
#define SPK_LRC 26
#define SPK_DIN 22
#define SPK_RATE 16000
#define SPK_VOLUME 0.25f    // 0.0 – 1.0  (classroom-friendly default)
#define SPK_TEST_ON_BOOT 0  // 1 = play a 2-second test tone at boot
#define CONNECTION_SOUNDS 0 // 1 = also beep on Wi-Fi/server disconnect & reconnect

// Uncomment to print every Realtime message in full (slow: 50-90 ms each)
// #define DEBUG_LOG

uint8_t *recBuf = nullptr; // 44-byte WAV header + audio
size_t recCapacity = 0;    // audio bytes that fit in recBuf

// ── Wi-Fi ─────────────────────────────────────────────────────
// Order at power-on:
//   1. the network saved through the setup page
//   2. WIFI_SSID / WIFI_PASS from secrets.h (optional default)
//   3. BACKUP_SSID / BACKUP_PASS from secrets.h (optional, e.g. a teacher hotspot)
//   4. v7.6: ask nearby DOTS devices over ESP-NOW (30 s); one that's connected
//      sends its network, which is then saved like the setup page would
//   5. setup page: hotspot "<DEVICE_CODE>-SETUP", password SETUP_AP_PASS
// Hold NEXT + BACK while powering on (3 s) to open the setup page directly.
#define SETUP_AP_PASS "dots1234"      // min 8 characters
#define WIFI_TRY_MS 20000UL           // per network
#define PORTAL_TIMEOUT_S 300          // setup page closes after 5 min, then retries
#define WIFI_LOST_RESTART_MS 120000UL // Wi-Fi gone this long → restart
#define REG_FAILS_TO_SETUP 12         // ~1 min without reaching Supabase → setup page

// ── Supabase config ───────────────────────────────────────────
#define SUPABASE_HOST "nacknvkbcjxuthtycdzj.supabase.co"
#define SUPABASE_KEY "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im5hY2tudmtiY2p4dXRodHljZHpqIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzkxMTU3NjcsImV4cCI6MjA5NDY5MTc2N30.tFeY8qDCWA43dYHVv72OPfDcp3dSzNB06mSYc1Hgx9I"

#define FW_VERSION "v8.0"

// ── Device pairing code ───────────────────────────────────────
// Type this code in the app: Student → Pair Device.
// Set per device in platformio.ini ([env:dots1], [env:dots2], ...).
#ifndef DEVICE_CODE
#define DEVICE_CODE "DOTS-0001"
#endif

// ── Device secret (AUDIT 3.4) ─────────────────────────────────
// Set per device in firmware/secrets.ini (never commit it). Proves to the
// server that answers really come from this device. Without it the device
// works as before (anon registration, no secret header).
#ifdef DEVICE_SECRET
#define DEVICE_SECRET_HEADER "x-device-secret: " DEVICE_SECRET "\r\n"
#else
#define DEVICE_SECRET_HEADER ""
#endif

char deviceId[40] = "";                                               // UUID from the devices table, fetched at boot
char pairedStudent[40] = "";                                          // student UUID this device is paired to ("" = none)
bool registerDevice();                                                // defined below
void publishEvent(const char *eventType, int posIndex, int totalLen); // defined below

#define REALTIME_PATH "/realtime/v1/websocket?apikey=" SUPABASE_KEY "&vsn=1.0.0"
#define REALTIME_PORT 443

// Channels
#define CHAN_COMMANDS "realtime:public:device_commands"
#define CHAN_EVENTS "realtime:public:device_events"
#define CHAN_PRESENCE "realtime:dots-presence" // app watches this to see who's online

// ── Shift register pins ───────────────────────────────────────
#define PIN_DATA 23
#define PIN_CLOCK 18
#define PIN_LATCH 21 // moved off GPIO5 (no need to unplug before upload anymore)
#define PIN_OE 25    // Output Enable (active LOW, PWM)
#define PIN_LED 2

// ── Button pins ───────────────────────────────────────────────
#define BTN_NEXT 16
#define BTN_BACK 14
#define BTN_ANSWER 13

// ── How each button is wired ──────────────────────────────────
// 1 = button connects the pin to GND   (pull-up,   pressed = LOW)
// 0 = button connects the pin to 3.3V  (pull-down, pressed = HIGH)
// GND wiring is preferred: stronger internal pull, less noise.
#define NEXT_TO_GND 1
#define BACK_TO_GND 1
#define ANSWER_TO_GND 1

#define NUM_CELLS 5 // 5x 74HC595 + 5x ULN2803, 6 solenoids each

// ── Timing ───────────────────────────────────────────────────
#define PUNCH_MS 400 // full-power push (v7.3: 250, v7.1b: 100)
#define HEARTBEAT_MS 25000
#define HB_REPLY_MS 15000          // heartbeat unanswered this long = dead link → reconnect
#define CMD_JOIN_TIMEOUT_MS 10000  // commands channel join unanswered → join again
#define RT_DOWN_RESTART_MS 60000UL // Realtime unreachable this long (no word up) → restart
#define MIN_TLS_HEAP 24000         // largest free block below this = secure connections fail
#define MEM_LOG_MS 60000           // [MEM] line
#define ALIVE_MS 3000     // "I'm alive" to the app (silence for 10 s = offline)
#define SAFETY_MS 60000UL // firmware-side kill-switch

#define OE_FULL 0
#define OE_HOLD 60 // hold power: lower number = MORE power. 60 = about 76% (was 30 = 88%; v7.1b: 89 = 65%)
#define OE_OFF 255

// ── Braille patterns ──────────────────────────────────────────
#define DOT1 (1 << 0)
#define DOT2 (1 << 1)
#define DOT3 (1 << 2)
#define DOT4 (1 << 3)
#define DOT5 (1 << 4)
#define DOT6 (1 << 5)

const uint8_t BRAILLE[26] = {
    /* A */ DOT1,
    /* B */ DOT1 | DOT2,
    /* C */ DOT1 | DOT4,
    /* D */ DOT1 | DOT4 | DOT5,
    /* E */ DOT1 | DOT5,
    /* F */ DOT1 | DOT2 | DOT4,
    /* G */ DOT1 | DOT2 | DOT4 | DOT5,
    /* H */ DOT1 | DOT2 | DOT5,
    /* I */ DOT2 | DOT4,
    /* J */ DOT2 | DOT4 | DOT5,
    /* K */ DOT1 | DOT3,
    /* L */ DOT1 | DOT2 | DOT3,
    /* M */ DOT1 | DOT3 | DOT4,
    /* N */ DOT1 | DOT3 | DOT4 | DOT5,
    /* O */ DOT1 | DOT3 | DOT5,
    /* P */ DOT1 | DOT2 | DOT3 | DOT4,
    /* Q */ DOT1 | DOT2 | DOT3 | DOT4 | DOT5,
    /* R */ DOT1 | DOT2 | DOT3 | DOT5,
    /* S */ DOT2 | DOT3 | DOT4,
    /* T */ DOT2 | DOT3 | DOT4 | DOT5,
    /* U */ DOT1 | DOT3 | DOT6,
    /* V */ DOT1 | DOT2 | DOT3 | DOT6,
    /* W */ DOT2 | DOT4 | DOT5 | DOT6,
    /* X */ DOT1 | DOT3 | DOT4 | DOT6,
    /* Y */ DOT1 | DOT3 | DOT4 | DOT5 | DOT6,
    /* Z */ DOT1 | DOT3 | DOT5 | DOT6,
};

// ── WebSocket client ──────────────────────────────────────────
WebSocketsClient wsClient;
bool wsConnected = false;
bool rtPaused = false;  // socket closed ON PURPOSE (answer upload) — keep the word
bool rtDropped = false; // connection was LOST (not paused) — play "reconnected" when back
unsigned long lastHeartbeat = 0;

// v7.5: realtime health
String cmdJoinRef;                   // ref of the last commands-channel join
bool cmdReady = false;               // commands channel join confirmed ("ok")
unsigned long cmdJoinSentAt = 0;
unsigned long cmdRejoinAt = 0;       // when to join again (0 = not scheduled)
int cmdRejoinTries = 0;
bool hbAwaiting = false;             // last heartbeat still waiting for its reply
unsigned long hbSentAt = 0;
bool rtForceReconnect = false;       // reconnect from loop() (never inside the event callback)
unsigned long rtDownSince = 0;       // Realtime unreachable since (0 = connected or paused)
volatile unsigned long ansIrqAt = 0; // ANSWER press caught by the interrupt (0 = none)
bool ansIrqBusy = false;             // ...and it happened while loop() was busy (>= 150 ms gap)
unsigned long lastLoopAt = 0;
int joinRef = 1;
String presenceJoinRef = ""; // ref of our presence join → track when it's accepted
bool presenceReady = false;  // joined → send "alive" signals
unsigned long lastAlive = 0;

// ── State machine ─────────────────────────────────────────────
enum State
{
  PUNCHING,
  HOLDING
};
State devState = HOLDING;
unsigned long stateTimer = 0;

// ── Safety timer ──────────────────────────────────────────────
bool energized = false;
unsigned long energizedAt = 0;

// ── Chunk buffer ──────────────────────────────────────────────
char chunkBuf[6] = "";
int chunkLen = 0;
char curWordId[40] = ""; // session_word_id of the word on the display ("" = none)

// ── Whole word (for NEXT / BACK paging on the device) ────────
#define MAX_WORD 40
#define PAGE_MIN_MS 300          // NEXT / BACK: at most one page change per 300 ms
char wordBuf[MAX_WORD + 1] = ""; // A-Z only
int wordLen = 0;
int partIdx = 0;   // which 5-letter part is on the cells (0 = first)
int partCount = 0; // how many parts the word has
unsigned long lastPageAt = 0;

// ═════════════════════════════════════════════════════════════
// v8.0: TIMING, BUTTON COUNTERS, TELEMETRY QUEUE (state + helpers)
// Nothing here talks to the network: items wait in RAM until a moment when
// the Realtime connection is closed anyway (see telemetryWindow()).
// ═════════════════════════════════════════════════════════════

// ── Clock ─────────────────────────────────────────────────────
volatile bool ntpSynced = false;    // NTP has set the clock at least once
volatile bool clockSyncDue = true;  // do a server clock sync at the next window
bool clockFromServer = false;       // set from the server's time (NTP never answered)
unsigned long lastClockSyncAt = 0;  // millis() of the last server sync (0 = never)
double clockOffsetMs = 0;           // best sample of the last sync: server − device
double clockRttMs = -1;             // its round trip (< 0 = no sync yet)
#define CLOCK_SYNC_EVERY_MS 3600000UL       // hourly (idle windows)
#define CLOCK_SYNC_AFTER_ANSWER_MS 7200000UL // after an answer only if 2 h overdue
#define CLOCK_SAMPLES 3

bool clockValid() { return time(nullptr) > 1700000000; } // set (after Nov 2023)

int64_t nowEpochMs()
{
  if (!clockValid())
    return 0;
  struct timeval tv;
  gettimeofday(&tv, nullptr);
  return (int64_t)tv.tv_sec * 1000 + tv.tv_usec / 1000;
}

// Epoch ms of an earlier millis() moment (0 = clock not set)
int64_t epochAt(unsigned long ms)
{
  int64_t now = nowEpochMs();
  return now ? now - (int64_t)(uint32_t)(millis() - ms) : 0;
}

// int64 → decimal text (Arduino's String has no int64 constructor here)
String i64s(int64_t v)
{
  char b[24];
  snprintf(b, sizeof(b), "%lld", (long long)v);
  return String(b);
}

void onNtpSync(struct timeval *) // runs in the SNTP task: flags only
{
  ntpSynced = true;
  clockFromServer = false;
  clockSyncDue = true; // the device clock moved: measure the server offset again
}

// After Wi-Fi connects. Doesn't wait: SNTP syncs in the background and
// re-syncs every hour by itself.
void clockStart()
{
  sntp_set_time_sync_notification_cb(onNtpSync);
  configTime(0, 0, "pool.ntp.org", "time.google.com");
  Serial.println("[CLK] NTP started (not waiting for it)");
}

// ── press_id: UUID v4 from the hardware random generator ──────
void makeUuid(char *out) // 37 bytes
{
  uint8_t b[16];
  for (int i = 0; i < 16; i += 4)
  {
    uint32_t r = esp_random();
    memcpy(b + i, &r, 4);
  }
  b[6] = (b[6] & 0x0F) | 0x40; // version 4
  b[8] = (b[8] & 0x3F) | 0x80; // variant
  snprintf(out, 37, "%02x%02x%02x%02x-%02x%02x-%02x%02x-%02x%02x-%02x%02x%02x%02x%02x%02x",
           b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7], b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]);
}

// ── DOTS devices online (from the dots-presence state) ────────
// Only devices track presence on that channel (the app just listens).
#define MAX_PEERS 8
char peerKey[MAX_PEERS][40];
int peerMetas[MAX_PEERS];
int peerCount = 0;
bool peersKnown = false;

void peerAdjust(const char *key, int delta)
{
  for (int i = 0; i < peerCount; i++)
    if (strcmp(peerKey[i], key) == 0)
    {
      peerMetas[i] += delta;
      if (peerMetas[i] <= 0)
      { // gone: move the last one into its place
        peerCount--;
        if (i != peerCount)
        {
          strlcpy(peerKey[i], peerKey[peerCount], sizeof(peerKey[i]));
          peerMetas[i] = peerMetas[peerCount];
        }
      }
      return;
    }
  if (delta > 0 && peerCount < MAX_PEERS)
  {
    strlcpy(peerKey[peerCount], key, sizeof(peerKey[peerCount]));
    peerMetas[peerCount++] = delta;
  }
}

// 1..8, or 0 = unknown (not sent)
uint8_t activeDevices()
{
  if (!peersKnown)
    return 0;
  int n = peerCount < 1 ? 1 : peerCount; // this device is one of them
  return (uint8_t)(n > MAX_PEERS ? MAX_PEERS : n);
}

int8_t rssiNow() // 0 = unknown (not sent)
{
  long r = WiFi.RSSI();
  return (r < 0 && r >= -127) ? (int8_t)r : 0;
}

// ── Button counters for the current session word ──────────────
// They follow the word of the last display_chunk and reset only when a
// display_chunk brings a different session_word_id (not when paging).
//   next / back: every debounced press (also ones the 300 ms limit ignores)
//   edge: NEXT / BACK at the first or last part
//   page: real part changes
//   holds: answers that were uploaded
//   taps: too-short ANSWER presses and "hold it" taps while busy
struct WordCounts
{
  char sw[40];
  uint16_t next, back, edge, page, taps, holds;
  bool dirty; // changed since last queued
};
WordCounts cnt = {};
#define COUNT(field)          \
  do                          \
  {                           \
    if (cnt.sw[0])            \
    {                         \
      cnt.field++;            \
      cnt.dirty = true;       \
    }                         \
  } while (0)

// ── Telemetry queue (RAM, sent in one batch to device-telemetry) ──
enum : uint8_t
{
  TI_STARTED,  // answer_started   (only when grade-answer may not have seen the press)
  TI_TIMING,   // answer_timing
  TI_COUNTS,   // button_counts
  TI_COMMAND,  // command_timing
  TI_CLOCK     // clock_sync_result
};
struct TItem
{
  uint8_t type;
  bool synced;    // false: the device clock wasn't set
  int8_t rssi;    // 0 = unknown
  uint8_t active; // 0 = unknown
  char id[40];    // press_id / command_id
  char sw[40];    // session_word_id
  int64_t t[4];   // epoch ms, 0 = unknown. started: press_at | timing: release,
                  // upload_done, result | command: received, displayed | clock: t0..t3
  uint16_t n[6];  // button counts
  float offset;   // clock offset / rtt at the time (rtt < 0 = unknown)
  float rtt;
};
#define TQ_CAP 32
TItem tq[TQ_CAP];
int tqLen = 0;
int tqTries = 0;           // failed sends of the items now at the front
uint32_t droppedCmd = 0;   // command timing dropped because the queue was full
uint32_t droppedOther = 0; // anything else dropped (never answer timing, see tqPush)
unsigned long telFailedAt = 0;     // last failed send (0 = none): no window for TEL_BACKOFF_MS
unsigned long lastCmdAt = 0;       // last command from the app (idle check)
// A session is running: the last session command was started / resumed, or
// a word arrived since. Paused, finished, unpaired or a fresh boot = not
// running. Idle telemetry only runs when not running (or the queue is big).
bool sessionRunning = false;
unsigned long wsUpAt = 0;          // Realtime (re)connected at
unsigned long lastAnswerEndAt = 0; // end of the last answer / test answer
unsigned long lastIdleFlushAt = 0;
unsigned long resultSoundMs = 0;   // T11 of the last answer (set in finishAnswer)
unsigned long wsMsgAtMs = 0;       // when the Realtime message being handled arrived

TItem tiNew(uint8_t type)
{
  TItem it;
  memset(&it, 0, sizeof(it));
  it.type = type;
  it.synced = clockValid();
  it.rssi = rssiNow();
  it.active = activeDevices();
  it.offset = (float)clockOffsetMs;
  it.rtt = (float)clockRttMs;
  return it;
}

void tqRemove(int i)
{
  if (i < 0 || i >= tqLen)
    return;
  memmove(&tq[i], &tq[i + 1], (tqLen - i - 1) * sizeof(TItem));
  tqLen--;
}

// Full queue: drop the oldest command timing. If there is none, the oldest
// clock result, then the oldest button counts. Answer timing is never
// dropped to make room (a new one is refused only if nothing else is left).
bool tqPush(const TItem &it)
{
  if (it.type == TI_COUNTS) // newer counts for the same word replace the older
    for (int i = 0; i < tqLen; i++)
      if (tq[i].type == TI_COUNTS && strcmp(tq[i].sw, it.sw) == 0)
      {
        tq[i] = it;
        return true;
      }
  if (tqLen == TQ_CAP)
  {
    int drop = -1;
    for (int i = 0; i < tqLen && drop < 0; i++)
      if (tq[i].type == TI_COMMAND)
        drop = i;
    if (drop >= 0)
    {
      tqRemove(drop);
      droppedCmd++;
    }
    else if (it.type == TI_COMMAND)
    {
      droppedCmd++;
      return false;
    }
    else
    {
      for (int i = 0; i < tqLen && drop < 0; i++)
        if (tq[i].type == TI_CLOCK)
          drop = i;
      for (int i = 0; i < tqLen && drop < 0; i++)
        if (tq[i].type == TI_COUNTS)
          drop = i;
      droppedOther++;
      if (drop < 0)
      {
        Serial.println("[TEL] Queue full of answer timing - newest item dropped");
        return false;
      }
      tqRemove(drop);
    }
    Serial.printf("[TEL] Queue full - dropped (command %u, other %u so far)\n",
                  (unsigned)droppedCmd, (unsigned)droppedOther);
  }
  tq[tqLen++] = it;
  return true;
}

void queueCounts(const WordCounts &c)
{
  if (!c.sw[0])
    return;
  TItem it = tiNew(TI_COUNTS);
  strlcpy(it.sw, c.sw, sizeof(it.sw));
  it.n[0] = c.next;
  it.n[1] = c.back;
  it.n[2] = c.edge;
  it.n[3] = c.page;
  it.n[4] = c.taps;
  it.n[5] = c.holds;
  tqPush(it);
}

// The current word's counts, if they changed since last queued
void queueCountsIfDirty()
{
  if (cnt.sw[0] && cnt.dirty)
  {
    queueCounts(cnt);
    cnt.dirty = false;
  }
}

// What the app hears in the "answering" message (extra fields; the app
// reads only id / code / showing / busy, so older apps are unaffected)
struct PressInfo
{
  const char *pressId;
  int64_t pressAt; // 0 = unknown (not sent)
  const char *sw;
  bool test;
};

// ── latency_test_answer waiting to run (it can't run inside the Realtime
//    callback: it closes that connection) ─────────────────────
struct PendingTest
{
  bool active;
  char pressId[40];
  char clipId[41];
  char sw[40];
  char cmdId[40];
  String url;
  unsigned long rxMs; // C3
};
PendingTest ptest;

// ── Heat budget (per coil, builds up across words) ────────────
// The 60 s timer limits ONE word. This limits words back to back.
// "Heat" = ms of on-time at full power: punch counts 1.0 per ms, hold
// counts HOLD_HEAT_WEIGHT per ms (the share of time OE lets the coil on).
// One 60 s word adds about 0.25 + 59.75 × 0.76 ≈ 46 s.
// Cooling is slower than heating, so 60 s words with 10 s breaks trip the
// cooldown during the 2nd word (46 − 5 + … ≥ 60).
// v7.8: was 60 s / 0.5 (refused words after ~1 min of an alphabet drill:
// dot 1 is in most letters). Now sized for a 50-60 min class:
//   - a dot held up NONSTOP reaches the limit after ~13 min (at 76% hold)
//   - a dot up less than ~57% of the time never reaches it
//   - after a cutoff, words come back after ~2 min of cooling
// Check: the first few classes, touch the solenoids and pins after the
// longest stretch. Too hot to keep a finger on (~55 °C+; PLA softens around
// 60 °C; students touch the pins) = lower HEAT_LIMIT_MS (e.g. 300000).
#define HEAT_LIMIT_MS 600000UL  // budget before a forced cooldown (10 min of full power)
#define HEAT_RESUME_MS 480000UL // words allowed again once every coil is below this (~2 min cooling)
#define COOL_RATE 1.0f          // 1 ms off removes 1 ms of "heat"
// OE is active LOW, so the outputs are ON for (255 - OE_HOLD) / 255 of the time
#define HOLD_HEAT_WEIGHT ((255 - OE_HOLD) / 255.0f) // OE_HOLD 60 → 0.76
// v7.9: 0 = no cooldown at all (heat is only logged). 1 = cooldown as in v7.8.
#define HEAT_BUDGET_ENABLED 0

uint8_t curPats[NUM_CELLS] = {0}; // what's latched right now
float coilHeat[NUM_CELLS][6] = {};
bool cooling = false;
unsigned long lastThermal = 0;

// ── Button debouncing ─────────────────────────────────────────
// A press/release only counts if the pin stays steady this long.
// Filters out electrical noise and contact bounce.
#define BTN_STABLE_MS 40 // must stay pressed/released this long to count
#define RELEASE_MS 80    // while recording: released this long = stop

struct Button
{
  uint8_t pin;
  const char *name;
  bool toGnd;              // wiring (see *_TO_GND above)
  int stable;              // last accepted level
  int raw;                 // last raw reading
  unsigned long changedAt; // when raw last changed
};
#define PRESSED_LVL(b) ((b).toGnd ? LOW : HIGH)
#define RELEASED_LVL(b) ((b).toGnd ? HIGH : LOW)

Button btnNext = {BTN_NEXT, "NEXT  ", NEXT_TO_GND, NEXT_TO_GND ? HIGH : LOW, NEXT_TO_GND ? HIGH : LOW, 0};
Button btnBack = {BTN_BACK, "BACK  ", BACK_TO_GND, BACK_TO_GND ? HIGH : LOW, BACK_TO_GND ? HIGH : LOW, 0};
Button btnAnswer = {BTN_ANSWER, "ANSWER", ANSWER_TO_GND, ANSWER_TO_GND ? HIGH : LOW, ANSWER_TO_GND ? HIGH : LOW, 0};

void buttonInit(Button &b)
{
  pinMode(b.pin, b.toGnd ? INPUT_PULLUP : INPUT_PULLDOWN);
}

bool isDown(Button &b) { return digitalRead(b.pin) == PRESSED_LVL(b); }

// v7.5: catches an ANSWER press even while loop() is busy (a reconnect,
// a sound, a punch), so a quick tap is never silently lost
void IRAM_ATTR onAnswerIrq() { ansIrqAt = millis(); }

// Returns true exactly once per real press (on the press edge).
bool buttonPressed(Button &b)
{
  int r = digitalRead(b.pin);
  unsigned long t = millis();
  if (r != b.raw)
  {
    b.raw = r;
    b.changedAt = t;
  }
  if (r != b.stable && t - b.changedAt >= BTN_STABLE_MS)
  {
    b.stable = r;
    Serial.printf("[PIN] %s (GPIO %d): %s\n", b.name, b.pin,
                  r == PRESSED_LVL(b) ? "PRESSED" : "released");
    return r == PRESSED_LVL(b);
  }
  return false;
}

// Blocks until the button has been released steadily (max 5s).
void waitForRelease(Button &b)
{
  unsigned long relSince = 0, start = millis();
  while (millis() - start < 5000)
  {
    if (!isDown(b))
    {
      if (!relSince)
        relSince = millis();
      else if (millis() - relSince >= RELEASE_MS)
        return;
    }
    else
      relSince = 0;
    delay(5);
  }
}

// ═════════════════════════════════════════════════════════════
// SPEAKER — feedback sounds (generated, no audio files)
// ═════════════════════════════════════════════════════════════

bool spkReady = false;

enum Wave : uint8_t
{
  SINE,
  SQUARE
};

struct Note
{
  float freq;  // Hz, 0 = silence
  uint16_t ms; // length
  Wave wave;
  bool decay; // true = bell-like fade out, false = steady
};

void spkInit()
{
  i2s_config_t cfg = {};
  cfg.mode = (i2s_mode_t)(I2S_MODE_MASTER | I2S_MODE_TX);
  cfg.sample_rate = SPK_RATE;
  cfg.bits_per_sample = I2S_BITS_PER_SAMPLE_16BIT;
  cfg.channel_format = I2S_CHANNEL_FMT_RIGHT_LEFT; // same sample on both sides
  cfg.communication_format = I2S_COMM_FORMAT_STAND_I2S;
  cfg.intr_alloc_flags = ESP_INTR_FLAG_LEVEL1;
  cfg.dma_buf_count = 6;
  cfg.dma_buf_len = 256;
  cfg.use_apll = false;
  cfg.tx_desc_auto_clear = true; // output silence when idle (no hum)

  i2s_pin_config_t pins = {};
  pins.bck_io_num = SPK_BCLK;
  pins.ws_io_num = SPK_LRC;
  pins.data_out_num = SPK_DIN;
  pins.data_in_num = I2S_PIN_NO_CHANGE;

  if (i2s_driver_install(SPK_PORT, &cfg, 0, NULL) != ESP_OK ||
      i2s_set_pin(SPK_PORT, &pins) != ESP_OK)
  {
    Serial.println("[SPK] ERROR: I2S init failed");
    return;
  }
  i2s_zero_dma_buffer(SPK_PORT);
  spkReady = true;
  Serial.println("[SPK] MAX98357A ready on I2S1");
}

void playNote(const Note &n)
{
  const uint32_t total = (uint32_t)SPK_RATE * n.ms / 1000;
  const uint32_t ramp = SPK_RATE * 5 / 1000; // 5ms fade in/out → no clicks
  int16_t buf[256];                          // 128 stereo frames
  float phase = 0.0f;
  const float step = 2.0f * PI * n.freq / SPK_RATE;
  uint32_t i = 0;

  while (i < total)
  {
    int frames = 0;
    for (; frames < 128 && i < total; frames++, i++)
    {
      float v = 0.0f;
      if (n.freq > 0)
      {
        float sn = sinf(phase);
        v = (n.wave == SQUARE) ? (sn >= 0 ? 0.5f : -0.5f) : sn; // squares are louder
        phase += step;
        if (phase > 2.0f * PI)
          phase -= 2.0f * PI;

        float env = 1.0f;
        if (n.decay)
          env = expf(-4.0f * (float)i / total); // bell fade
        if (i < ramp)
          env *= (float)i / ramp;
        if (total - i < ramp)
          env *= (float)(total - i) / ramp;
        v *= env;
      }
      int16_t s16 = (int16_t)(v * SPK_VOLUME * 32767.0f);
      buf[frames * 2] = s16;     // left  (the amp plays this one)
      buf[frames * 2 + 1] = s16; // right
    }
    size_t written;
    i2s_write(SPK_PORT, buf, frames * 4, &written, portMAX_DELAY);
  }
}

void playMelody(const Note *notes, size_t count)
{
  if (!spkReady)
  {
    Serial.println("[SPK] skipped — speaker not initialised");
    return;
  }
  Serial.printf("[SPK] playing %u note(s)\n", (unsigned)count);
  for (size_t k = 0; k < count; k++)
    playNote(notes[k]);
  // let the last DMA buffers drain before returning
  delay(30);
}

// ── The sound set ─────────────────────────────────────────────
const Note SND_CORRECT[] = {{1047, 90, SINE, false}, {1319, 90, SINE, false}, {1568, 320, SINE, true}};
// "wah-wah-wah", falling. (v7.3 used one 150 Hz buzz: too low for the small speaker, barely audible)
const Note SND_WRONG[] = {{523, 170, SQUARE, false}, {0, 50, SINE, false}, {392, 170, SQUARE, false}, {0, 50, SINE, false}, {294, 380, SQUARE, true}};
const Note SND_REVIEW[] = {{660, 110, SINE, false}, {0, 70, SINE, false}, {660, 110, SINE, false}};
// v7.5: longer and two-tone, so they're heard over a classroom (were one 60 ms beep each)
const Note SND_REC_ON[] = {{1200, 90, SINE, false}, {1600, 120, SINE, false}};  // "listening": rising
const Note SND_REC_OFF[] = {{1000, 90, SINE, false}, {700, 120, SINE, false}};  // "got it": falling
const Note SND_HOLD[] = {{1000, 70, SINE, false}, {0, 60, SINE, false}, {1000, 70, SINE, false}}; // tapped: hold it while speaking
const Note SND_NEWWORD[] = {{880, 120, SINE, true}, {1320, 220, SINE, true}};
const Note SND_ERROR[] = {{250, 120, SQUARE, false}, {0, 80, SINE, false}, {250, 120, SQUARE, false}, {0, 80, SINE, false}, {250, 120, SQUARE, false}};
const Note SND_READY[] = {{523, 100, SINE, false}, {659, 100, SINE, false}, {784, 220, SINE, true}};
// Connection status
const Note SND_DISCONNECTED[] = {{659, 120, SINE, false}, {523, 120, SINE, false}, {392, 320, SINE, true}};
const Note SND_RECONNECTED[] = {{523, 100, SINE, false}, {784, 220, SINE, true}};
// Pairing (teacher assigns / removes this device for a student)
const Note SND_PAIRED[] = {{784, 150, SINE, false}, {1175, 380, SINE, true}};
const Note SND_UNPAIRED[] = {{1175, 150, SINE, false}, {784, 380, SINE, true}};
// Session events (sent by the teacher's app)
const Note SND_START[] = {{660, 100, SINE, false}, {880, 100, SINE, false}, {1320, 260, SINE, true}};
const Note SND_PAUSED[] = {{784, 150, SINE, false}, {523, 280, SINE, true}};
const Note SND_RESUMED[] = {{523, 150, SINE, false}, {784, 280, SINE, true}};
const Note SND_FINISHED[] = {{523, 120, SINE, false}, {659, 120, SINE, false}, {784, 120, SINE, false}, {1047, 480, SINE, true}};
// Wi-Fi setup page is open (teacher must pick a network)
const Note SND_SETUP[] = {{440, 150, SINE, false}, {660, 150, SINE, false}, {440, 150, SINE, false}, {660, 300, SINE, true}};
// NEXT / BACK paging
const Note SND_PAGE[] = {{1200, 50, SINE, false}};                                             // moved to another part
const Note SND_EDGE[] = {{500, 70, SINE, false}, {0, 50, SINE, false}, {500, 70, SINE, false}}; // already at first / last part

#define PLAY(snd) playMelody(snd, sizeof(snd) / sizeof(snd[0]))

// ═════════════════════════════════════════════════════════════
// HARDWARE
// ═════════════════════════════════════════════════════════════

void oeFullPower() { analogWrite(PIN_OE, OE_FULL); }
void oeHoldPower() { analogWrite(PIN_OE, OE_HOLD); }
void oeOff() { analogWrite(PIN_OE, OE_OFF); }

// Push one pattern per cell down the daisy chain.
// The FIRST byte shifted ends up in the LAST chip, so send cell 5 first.
// Dots 1-6 are on Q2-Q7, hence the << 2.  Push-type: 1 = coil ON = dot UP.
void shiftCells(const uint8_t *pats)
{
  memcpy(curPats, pats, NUM_CELLS);
  digitalWrite(PIN_LATCH, LOW);
  for (int c = NUM_CELLS - 1; c >= 0; c--)
    shiftOut(PIN_DATA, PIN_CLOCK, MSBFIRST, (pats[c] & 0x3F) << 2);
  digitalWrite(PIN_LATCH, HIGH);
}

// Every coil in every cell OFF
void allCoilsOff()
{
  oeOff();
  uint8_t zeros[NUM_CELLS] = {0};
  shiftCells(zeros);
}

void clearDisplay()
{
  allCoilsOff();
  digitalWrite(PIN_LED, LOW);
  chunkBuf[0] = '\0';
  chunkLen = 0;
  devState = HOLDING; // stop punch->hold from re-enabling OE
  energized = false;
  curWordId[0] = '\0';
  wordBuf[0] = '\0';
  wordLen = 0;
  partIdx = 0;
  partCount = 0;
  Serial.println("[SAFETY] All coils OFF");
}

// Heat bookkeeping, called from loop(). Coils that are ON gain heat at the
// power they actually get (punch 1.0, hold HOLD_HEAT_WEIGHT); coils that
// are OFF lose it at COOL_RATE.
void thermalTick(unsigned long now)
{
  unsigned long dt = now - lastThermal;
  if (dt < 50)
    return;
  lastThermal = now;
  const float weight = devState == PUNCHING ? 1.0f : HOLD_HEAT_WEIGHT;
  bool hot = false, cooled = true;
  float maxHeat = 0;
  for (int c = 0; c < NUM_CELLS; c++)
    for (int d = 0; d < 6; d++)
    {
      float &h = coilHeat[c][d];
      if (energized && (curPats[c] & (1 << d)))
        h += dt * weight;
      else
        h = h > dt * COOL_RATE ? h - dt * COOL_RATE : 0;
      if (h >= HEAT_LIMIT_MS)
        hot = true;
      if (h >= HEAT_RESUME_MS)
        cooled = false;
      if (h > maxHeat)
        maxHeat = h;
    }

  // For tuning HEAT_LIMIT_MS on the bench: the hottest coil every 5 s
  static unsigned long lastHeatLog = 0;
  if (maxHeat > 0 && now - lastHeatLog >= 5000)
  {
    lastHeatLog = now;
    Serial.printf("[HEAT] hottest coil %.1f s of %.1f s budget%s\n",
                  maxHeat / 1000.0f, HEAT_LIMIT_MS / 1000.0f, cooling ? " (cooling down)" : "");
  }
  if (HEAT_BUDGET_ENABLED && energized && hot)
  {
    Serial.println("[SAFETY] Heat budget used up - cooling down");
    clearDisplay();
    cooling = true;
    publishEvent("thermal_cutoff", 0, 0);
  }
  else if (cooling && cooled)
  {
    Serial.println("[SAFETY] Cooled down - words allowed again");
    cooling = false;
    publishEvent("cooled", 0, 0);
  }
}

// v7.4: before raising chunkBuf, check that every coil it needs has at least
// MIN_SHOW_MS of heat budget left. If not, start the cooldown now instead of
// raising the word and cutting it off half a second later.
#define MIN_SHOW_MS 10000UL // v7.8: was 15 s
bool chunkHasHeatRoom()
{
  if (!HEAT_BUDGET_ENABLED)
    return true; // v7.9: cooldown off
  for (int i = 0; i < chunkLen && i < NUM_CELLS; i++)
  {
    uint8_t pat = BRAILLE[chunkBuf[i] - 'A'];
    for (int d = 0; d < 6; d++)
      if ((pat & (1 << d)) && coilHeat[i][d] + MIN_SHOW_MS >= HEAT_LIMIT_MS)
      {
        Serial.printf("[SAFETY] Cell %d dot %d too hot (%.1f s of %.1f s) - cooling down first\n",
                      i + 1, d + 1, coilHeat[i][d] / 1000.0f, HEAT_LIMIT_MS / 1000.0f);
        clearDisplay();
        cooling = true;
        publishEvent("thermal_cutoff", 0, 0);
        PLAY(SND_ERROR);
        return false;
      }
  }
  return true;
}

// Show the whole chunk at once: letter i on cell i
void showChunk()
{
  uint8_t target[NUM_CELLS] = {0};
  uint8_t building[NUM_CELLS] = {0};

  for (int i = 0; i < chunkLen && i < NUM_CELLS; i++)
    target[i] = BRAILLE[chunkBuf[i] - 'A'];

  Serial.printf("[SHOW] '%s' on %d cell(s)\n", chunkBuf, chunkLen);

  // Staggered firing — raise one dot at a time, 8ms apart, to avoid 5V sag
  shiftCells(building);
  oeFullPower();
  delay(10);
  for (int c = 0; c < NUM_CELLS; c++)
  {
    for (int d = 0; d < 6; d++)
    {
      if (target[c] & (1 << d))
      {
        building[c] |= (1 << d);
        shiftCells(building);
        delay(8);
      }
    }
  }

  digitalWrite(PIN_LED, HIGH);
  devState = PUNCHING;
  stateTimer = millis();
}

// Coil safety, called from loop() AND from inside the answer upload
// (which blocks loop() for up to ~40 s): punch → hold, heat budget, 60 s timer.
// ── Loop watchdog (v7.7) ──────────────────────────────────────
// If loop() (or a long step inside it) stops for LOOP_WDT_S, the chip
// restarts and prints a backtrace of where it was stuck. Fed from loop(),
// coilSafetyTick() (which runs inside the answer upload too) and the Wi-Fi
// waits. Switched off around the Wi-Fi setup page, which waits for minutes.
#define LOOP_WDT_S 30
bool loopWdtOn = false;
inline void wdtFeed()
{
  if (loopWdtOn)
    esp_task_wdt_reset();
}
void loopWdtStart()
{
  esp_task_wdt_init(LOOP_WDT_S, true); // already set up by the core: this changes the timeout
  if (esp_task_wdt_add(NULL) == ESP_OK)
  {
    loopWdtOn = true;
    Serial.printf("[WDT] Loop watchdog on (%d s)\n", LOOP_WDT_S);
  }
}
void loopWdtPause()
{
  if (loopWdtOn)
  {
    esp_task_wdt_delete(NULL);
    loopWdtOn = false;
  }
}

void coilSafetyTick()
{
  wdtFeed();

  // v7.8: LED blinks while cooling down (words are refused until it stops)
  static bool ledBlinking = false;
  if (cooling)
  {
    digitalWrite(PIN_LED, (millis() / 400) % 2 ? HIGH : LOW);
    ledBlinking = true;
  }
  else if (ledBlinking)
  {
    digitalWrite(PIN_LED, chunkLen > 0 ? HIGH : LOW);
    ledBlinking = false;
  }
  unsigned long now = millis();

  // ── Punch → hold ──────────────────────────────────────────
  if (devState == PUNCHING && now - stateTimer >= PUNCH_MS)
  {
    oeHoldPower();
    devState = HOLDING;
  }

  // ── Heat budget across words ──────────────────────────────
  thermalTick(now);

  // ── Firmware kill-switch (backup for app crash) ───────────
  if (energized && now - energizedAt >= SAFETY_MS)
  {
    Serial.println("[SAFETY] 60s firmware timeout");
    clearDisplay();
  }
}

// ═════════════════════════════════════════════════════════════
// SUPABASE REALTIME — SEND
// ═════════════════════════════════════════════════════════════

void rtSend(const String &json)
{
  if (wsConnected)
  {
    wsClient.sendTXT(json.c_str());
#ifdef DEBUG_LOG
    Serial.printf("→ Supabase: %s\n", json.c_str());
#endif
  }
  else
  {
    Serial.println("[RT] Not connected — message dropped");
  }
}

// Listen for INSERTs on device_commands, filtered to THIS device
void joinCommandsChannel()
{
  JsonDocument msg;
  msg["topic"] = CHAN_COMMANDS;
  msg["event"] = "phx_join";
  cmdJoinRef = String(joinRef);
  msg["ref"] = String(joinRef++);
  cmdReady = false;
  cmdJoinSentAt = millis();

  JsonObject cfg = msg["payload"]["config"].to<JsonObject>();
  cfg["broadcast"]["self"] = false;
  cfg["presence"]["key"] = "";
  cfg["private"] = false;

  JsonObject pc = cfg["postgres_changes"].add<JsonObject>();
  pc["event"] = "INSERT";
  pc["schema"] = "public";
  pc["table"] = "device_commands";
  pc["filter"] = String("device_id=eq.") + deviceId;

  // Also watch our own row in "devices" → pairing changes
  JsonObject pd = cfg["postgres_changes"].add<JsonObject>();
  pd["event"] = "UPDATE";
  pd["schema"] = "public";
  pd["table"] = "devices";
  pd["filter"] = String("id=eq.") + deviceId;

  msg["payload"]["access_token"] = SUPABASE_KEY;

  String out;
  serializeJson(msg, out);
  rtSend(out);
}

// Broadcast channel for button events (unchanged behaviour)
void joinEventsChannel()
{
  String msg = "{\"topic\":\"" CHAN_EVENTS "\","
               "\"event\":\"phx_join\","
               "\"payload\":{\"config\":{\"broadcast\":{\"self\":false}}},"
               "\"ref\":\"" +
               String(joinRef++) + "\"}";
  rtSend(msg);
}

// Same as rtSend, without printing (for the frequent "alive" signal)
void rtSendQuiet(const String &json)
{
  if (wsConnected)
    wsClient.sendTXT(json.c_str());
}

// v8.0: the press of an answer, added to the "answering" message
void addPressInfo(JsonObject m, const PressInfo *pi)
{
  if (!pi)
    return;
  m["press_id"] = pi->pressId;
  if (pi->pressAt)
    m["press_at"] = pi->pressAt; // epoch ms (device clock)
  if (pi->sw && pi->sw[0])
    m["session_word_id"] = pi->sw;
  m["firmware_version"] = FW_VERSION;
  if (pi->test)
    m["test"] = true;
}

// "I'm alive" broadcast every ALIVE_MS. busy = "answer" just before the
// socket closes on purpose for an answer upload (app waits longer then).
// v8.0: busy = "sync" before a telemetry window (also closes it on purpose)
void sendAlive(const char *busy = "", const PressInfo *pi = nullptr)
{
  if (!presenceReady)
    return;
  JsonDocument d;
  d["topic"] = CHAN_PRESENCE;
  d["event"] = "broadcast";
  d["ref"] = String(joinRef++);
  JsonObject p = d["payload"].to<JsonObject>();
  p["type"] = "broadcast";
  p["event"] = "alive";
  JsonObject m = p["payload"].to<JsonObject>();
  m["id"] = deviceId;
  m["code"] = DEVICE_CODE;
  m["showing"] = chunkBuf;
  if (busy[0])
    m["busy"] = busy;
  addPressInfo(m, pi);
  String out;
  serializeJson(d, out);
  rtSendQuiet(out);
}

// Presence: the app sees this device as "online" while this channel is joined.
// Key = our UUID. Payload says what we're showing, so the app can re-send
// the word after a power cut / reconnect.
void joinPresenceChannel()
{
  presenceJoinRef = String(joinRef++);
  String msg = String("{\"topic\":\"" CHAN_PRESENCE "\",\"event\":\"phx_join\","
                      "\"payload\":{\"config\":{\"broadcast\":{\"self\":false},"
                      "\"presence\":{\"key\":\"") +
               deviceId + "\",\"enabled\":true},\"private\":false},"
                          "\"access_token\":\"" SUPABASE_KEY "\"},"
                          "\"ref\":\"" +
               presenceJoinRef + "\"}";
  rtSend(msg);
}

void trackPresence(const char *busy = "", const PressInfo *pi = nullptr)
{
  JsonDocument d;
  d["topic"] = CHAN_PRESENCE;
  d["event"] = "presence";
  d["ref"] = String(joinRef++);
  JsonObject p = d["payload"].to<JsonObject>();
  p["type"] = "presence";
  p["event"] = "track";
  JsonObject m = p["payload"].to<JsonObject>();
  m["device_id"] = deviceId;
  m["code"] = DEVICE_CODE;
  m["showing"] = chunkBuf; // "" = display is clear
  if (busy[0])
    m["busy"] = busy; // e.g. "answer": socket closes for a while on purpose
  addPressInfo(m, pi);
  String out;
  serializeJson(d, out);
  rtSend(out);
}

void sendHeartbeat()
{
  rtSend("{\"topic\":\"phoenix\",\"event\":\"heartbeat\",\"payload\":{},\"ref\":\"hb\"}");
}

// v7.5: the commands channel (words from the app) didn't join: try again
// after 2, 4, 8, 16, 30 s; after 5 tries reconnect the whole socket.
void scheduleCmdRejoin(const char *why)
{
  cmdReady = false;
  if (cmdRejoinTries >= 5)
  {
    Serial.printf("[RT] Commands channel failed 5 times (%s) - reconnecting\n", why);
    cmdRejoinTries = 0;
    cmdRejoinAt = 0;
    rtForceReconnect = true;
    return;
  }
  unsigned long wait = 2000UL << cmdRejoinTries;
  if (wait > 30000UL)
    wait = 30000UL;
  cmdRejoinTries++;
  cmdRejoinAt = millis() + wait;
  if (cmdRejoinAt == 0)
    cmdRejoinAt = 1;
  Serial.printf("[RT] Commands channel not ready (%s) - joining again in %lu s\n", why, wait / 1000);
}

void publishEvent(const char *eventType, int posIndex, int totalLen)
{
  char payload[256];
  snprintf(payload, sizeof(payload),
           "{\"device_id\":\"%s\",\"event_type\":\"%s\","
           "\"letter_index\":%d,\"chunk_length\":%d}",
           deviceId, eventType, posIndex, totalLen);

  String msg = "{\"topic\":\"" CHAN_EVENTS "\","
               "\"event\":\"broadcast\","
               "\"payload\":{\"type\":\"broadcast\",\"event\":\"device_event\","
               "\"payload\":" +
               String(payload) + "},"
                                 "\"ref\":\"" +
               String(joinRef++) + "\"}";
  rtSend(msg);
}

// ═════════════════════════════════════════════════════════════
// SUPABASE REALTIME — RECEIVE
// ═════════════════════════════════════════════════════════════

// Incoming shape:
// { "event":"postgres_changes",
//   "payload":{ "data":{ "type":"INSERT",
//                        "record":{ "device_id":"<uuid>",
//                                   "payload":{ "chunk":"HELLO", ... } } } } }
// Teacher paired / unpaired this device in the app
void handleDeviceUpdate(JsonDocument &doc)
{
  JsonObject row = doc["payload"]["data"]["record"];
  if (row.isNull())
    return;
  const char *ps = row["paired_student_id"] | "";

  if (strcmp(ps, pairedStudent) == 0)
    return; // e.g. our own status update — pairing unchanged
  clockSyncDue = true; // v8.0: e.g. paired to TEST01 for a latency test: sync first

  if (ps[0])
  {
    Serial.printf("[PAIR] Paired to student %s\n", ps);
    PLAY(SND_PAIRED);
  }
  else
  {
    Serial.println("[PAIR] Unpaired");
    sessionRunning = false; // v8.0
    if (chunkLen > 0)
      clearDisplay(); // no longer controlled by a session — drop the coils
    PLAY(SND_UNPAIRED);
  }
  strlcpy(pairedStudent, ps, sizeof(pairedStudent));
}

void handleCommand(JsonDocument &doc)
{
  JsonObject data = doc["payload"]["data"];
  if (data.isNull())
    return;

  JsonObject row = data["record"];
  if (row.isNull())
    row = data["new"]; // fallback, older format
  if (row.isNull())
  {
    Serial.println("[CMD] No row in message");
    return;
  }

  const char *targetId = row["device_id"];
  if (!targetId || strcmp(targetId, deviceId) != 0)
  {
    Serial.println("[CMD] Ignored — not for this device");
    return;
  }

  const char *chunk = row["payload"]["chunk"];
  const char *ctype = row["command_type"] | "display_chunk";
  const unsigned long rxMs = wsMsgAtMs; // v8.0: C3, when this message arrived
  const char *cmdId = row["id"] | "";
  lastCmdAt = millis();

  // ── v8.0: latency test answer (admin only, see migration 30) ──
  // Runs from loop(): it closes the Realtime connection, which can't be
  // done inside this callback.
  if (strcmp(ctype, "latency_test_answer") == 0)
  {
    JsonObject p = row["payload"];
    const char *pid = p["press_id"] | "";
    const char *clip = p["clip_id"] | "";
    const char *url = p["clip_url"] | "";
    if (ptest.active)
    {
      Serial.println("[TEST] A test answer is already waiting - this one is ignored");
      return;
    }
    if (strlen(pid) != 36 || !clip[0] || !url[0])
    {
      Serial.println("[TEST] latency_test_answer without press_id / clip_id / clip_url - ignored");
      return;
    }
    ptest.active = true;
    strlcpy(ptest.pressId, pid, sizeof(ptest.pressId));
    strlcpy(ptest.clipId, clip, sizeof(ptest.clipId));
    strlcpy(ptest.sw, p["session_word_id"] | "", sizeof(ptest.sw));
    strlcpy(ptest.cmdId, cmdId, sizeof(ptest.cmdId));
    ptest.url = url;
    ptest.rxMs = rxMs;
    Serial.printf("[TEST] Test answer queued: clip '%s'\n", ptest.clipId);
    return;
  }

  // ── KILL-SWITCH (also used for session events) ─────────────
  if (!chunk || !chunk[0])
  {
    Serial.printf("[CMD] Kill-switch received (%s)\n", ctype);
    clearDisplay();

    if (strcmp(ctype, "session_started") == 0)
      PLAY(SND_START);
    else if (strcmp(ctype, "session_paused") == 0)
      PLAY(SND_PAUSED);
    else if (strcmp(ctype, "session_resumed") == 0)
      PLAY(SND_RESUMED);
    else if (strcmp(ctype, "session_finished") == 0)
      PLAY(SND_FINISHED);
    // v8.0: session state for idle telemetry (a plain clear changes nothing)
    if (strcmp(ctype, "session_started") == 0 || strcmp(ctype, "session_resumed") == 0)
      sessionRunning = true;
    else if (strcmp(ctype, "session_paused") == 0 || strcmp(ctype, "session_finished") == 0)
      sessionRunning = false;
    queueCountsIfDirty(); // v8.0: the word was cleared: its counts so far
    return;
  }

  // ── Load chunk (uppercase, A-Z only, max 5) ────────────────
  chunkLen = 0;
  for (int i = 0; chunk[i] && chunkLen < 5; i++)
  {
    char c = toupper((unsigned char)chunk[i]);
    if (c >= 'A' && c <= 'Z')
      chunkBuf[chunkLen++] = c;
  }
  chunkBuf[chunkLen] = '\0';

  Serial.printf("[CMD] Chunk received: '%s' (%d letters)\n", chunkBuf, chunkLen);

  if (chunkLen == 0)
  {
    clearDisplay();
    queueCountsIfDirty(); // v8.0
    return;
  }

  // ── Keep the whole word for NEXT / BACK (A-Z only, up to 40) ──
  // The app sends payload.word (whole word) and payload.chunk_index (which
  // 5-letter part this is). If the word doesn't match the chunk, the chunk
  // alone is the "word" (one part, nothing to page).
  const char *w = row["payload"]["word"] | "";
  wordLen = 0;
  for (int i = 0; w[i] && wordLen < MAX_WORD; i++)
  {
    char c = toupper((unsigned char)w[i]);
    if (c >= 'A' && c <= 'Z')
      wordBuf[wordLen++] = c;
  }
  wordBuf[wordLen] = '\0';
  partCount = (wordLen + 4) / 5;
  partIdx = row["payload"]["chunk_index"] | 0;
  if (partIdx < 0 || partIdx >= partCount ||
      strncmp(wordBuf + partIdx * 5, chunkBuf, chunkLen) != 0 ||
      (wordLen - partIdx * 5 < 5 ? wordLen - partIdx * 5 : 5) != chunkLen)
  {
    memcpy(wordBuf, chunkBuf, chunkLen + 1);
    wordLen = chunkLen;
    partCount = 1;
    partIdx = 0;
  }
  if (partCount > 1)
    Serial.printf("[CMD] Word '%s': part %d of %d\n", wordBuf, partIdx + 1, partCount);

  if (cooling)
  { // heat budget used up: refuse words until the coils have cooled
    Serial.println("[SAFETY] Cooling down - word refused");
    clearDisplay();
    PLAY(SND_ERROR);
    return;
  }

  if (!chunkHasHeatRoom())
    return; // would be cut off within seconds: cool down first

  strlcpy(curWordId, row["payload"]["session_word_id"] | "", sizeof(curWordId));

  sessionRunning = true; // v8.0: a word arrived (also after a reboot mid-session)

  // v8.0: counters follow the session word; a new word starts new counts
  // (the outgoing word's counts are queued once the new dots are up)
  WordCounts outgoing = {};
  bool sendOutgoing = false;
  if (strcmp(curWordId, cnt.sw) != 0)
  {
    if (cnt.sw[0] && cnt.dirty)
    {
      outgoing = cnt;
      sendOutgoing = true;
    }
    memset(&cnt, 0, sizeof(cnt));
    strlcpy(cnt.sw, curWordId, sizeof(cnt.sw));
  }

  PLAY(SND_NEWWORD); // sound first ("a new word is ready")...
  energized = true;
  energizedAt = millis(); // 60s firmware timer starts per new chunk
  showChunk();            // ...then pins; loop() drops to hold power 100 ms later

  // v8.0: C3 / C4 (last dot of this part is up), queued for later
  const unsigned long upMs = millis();
  if (cmdId[0])
  {
    TItem it = tiNew(TI_COMMAND);
    strlcpy(it.id, cmdId, sizeof(it.id));
    it.t[0] = epochAt(rxMs);
    it.t[1] = epochAt(upMs);
    tqPush(it);
  }
  if (sendOutgoing)
    queueCounts(outgoing);
}

void onWsEvent(WStype_t type, uint8_t *payload, size_t length)
{
  switch (type)
  {

  case WStype_CONNECTED:
    wsConnected = true;
    rtPaused = false;
    cmdReady = false;
    cmdRejoinAt = 0;
    cmdRejoinTries = 0;
    hbAwaiting = false;
    rtDownSince = 0;
    lastCmdAt = millis(); // v8.0: idle telemetry waits for a quiet stretch after this
    wsUpAt = millis();    // v8.0: ...and gives the app time to re-send its word first
    wsClient.setReconnectInterval(1000); // back to quick reconnects (after an answer upload)
    Serial.println("\n[RT] Connected to Supabase Realtime!");
    {
      static bool firstConnect = true;
      if (firstConnect)
      {
        firstConnect = false;
        PLAY(SND_READY); // device is ready for the session
      }
      else if (rtDropped)
      {
#if CONNECTION_SOUNDS
        PLAY(SND_RECONNECTED); // back online after a real drop
#endif
      }
      // (after an answer upload pause: silent — that's routine)
      rtDropped = false;
    }
    // (No registerDevice() here: a 2nd TLS connection while this one is
    //  open runs out of RAM. Boot registration already set status.)
    joinCommandsChannel();
    joinEventsChannel();
    joinPresenceChannel(); // tracked once the join is accepted (see phx_reply)
    lastHeartbeat = millis();
    break;

  case WStype_DISCONNECTED:
  {
    bool wasConnected = wsConnected; // reconnect attempts also fire this event
    wsConnected = false;
    presenceReady = false;
    cmdReady = false;
    cmdRejoinAt = 0;
    hbAwaiting = false;
    if (!wasConnected && !rtPaused)
      wsClient.setReconnectInterval(5000); // a failed attempt: give the buttons time between tries
    if (rtPaused)
    {
      // Planned pause for an answer upload: keep the word on the display.
      // The 60s firmware timer still protects the coils.
      Serial.println("[RT] Paused for answer upload");
    }
    else
    {
      if (wasConnected)
      {
        Serial.println("[RT] Disconnected. Will retry...");
        rtDropped = true;
        clearDisplay(); // real drop: no way to receive the kill-switch
#if CONNECTION_SOUNDS
        PLAY(SND_DISCONNECTED); // once per drop, not on every retry
#endif
      }
      else if (chunkLen > 0)
      {
        clearDisplay();
      }
    }
    break;
  }

  case WStype_TEXT:
  {
    wsMsgAtMs = millis(); // v8.0: C3 for a command (before parsing)
    hbAwaiting = false;   // anything from the server proves the link is alive
#ifdef DEBUG_LOG
    Serial.printf("← Supabase: %.*s\n", (int)length, (char *)payload);
#endif

    JsonDocument doc;
    DeserializationError err = deserializeJson(doc, payload, length);
    if (err)
    {
      Serial.printf("[ERR] JSON parse failed: %s\n", err.c_str());
      break;
    }

    const char *event = doc["event"];
    if (!event)
      break;

    if (strcmp(event, "phx_reply") == 0)
    {
      const char *status = doc["payload"]["status"];
      const char *ref = doc["ref"] | "";
      if (strcmp(ref, "hb") == 0)
      { // heartbeat answered: the link is alive
        hbAwaiting = false;
        break;
      }
      Serial.printf("[RT] Join/reply status: %s\n", status ? status : "?");
      if (cmdJoinRef.length() && cmdJoinRef == ref)
      {
        if (status && strcmp(status, "ok") == 0)
        {
          cmdReady = true;
          cmdRejoinTries = 0;
          cmdRejoinAt = 0;
          Serial.println("[RT] Commands channel ready");
        }
        else
        {
          const char *why = doc["payload"]["response"]["reason"] | "join refused";
          scheduleCmdRejoin(why);
        }
      }
      if (presenceJoinRef.length() && presenceJoinRef == ref && status && strcmp(status, "ok") == 0)
      {
        trackPresence(); // "I'm online, showing <chunk>"
        presenceReady = true;
        sendAlive();
        lastAlive = millis();
      }
      break;
    }

    // v7.5: Supabase reports a failed database subscription as a "system"
    // event (status "error"), and a crashed channel as "phx_error"
    if (strcmp(event, "system") == 0 || strcmp(event, "phx_error") == 0)
    {
      const char *topic = doc["topic"] | "";
      const char *st = doc["payload"]["status"] | "";
      if (strcmp(topic, CHAN_COMMANDS) == 0 &&
          (strcmp(event, "phx_error") == 0 || strcmp(st, "error") == 0))
      {
        Serial.printf("[RT] Commands channel %s: %s\n", event,
                      (const char *)(doc["payload"]["message"] | ""));
        scheduleCmdRejoin(event);
      }
      break;
    }

    // v8.0: who else is online (for active_devices). The full list comes
    // on every (re)join, then only the changes.
    if (strcmp(event, "presence_state") == 0 || strcmp(event, "presence_diff") == 0)
    {
      if (strcmp(doc["topic"] | "", CHAN_PRESENCE) != 0)
        break;
      if (event[9] == 's')
      { // presence_state
        peerCount = 0;
        for (JsonPair kv : doc["payload"].as<JsonObject>())
          peerAdjust(kv.key().c_str(), kv.value()["metas"].size());
      }
      else
      {
        for (JsonPair kv : doc["payload"]["joins"].as<JsonObject>())
          peerAdjust(kv.key().c_str(), kv.value()["metas"].size());
        for (JsonPair kv : doc["payload"]["leaves"].as<JsonObject>())
          peerAdjust(kv.key().c_str(), -(int)kv.value()["metas"].size());
      }
      peersKnown = true;
      break;
    }

    if (strcmp(event, "postgres_changes") == 0)
    {
      const char *table = doc["payload"]["data"]["table"] | "";
      if (strcmp(table, "devices") == 0)
        handleDeviceUpdate(doc);
      else
        handleCommand(doc);
    }
    break;
  }

  case WStype_ERROR:
    Serial.println("[RT] WebSocket error");
    if (!rtPaused)
      clearDisplay();
    break;

  default:
    break;
  }
}

// ═════════════════════════════════════════════════════════════
// DEVICE REGISTRATION (REST)
// ═════════════════════════════════════════════════════════════

// Upserts this device into the devices table by DEVICE_CODE,
// sets status = "connected", and stores the row's UUID in deviceId.
// Keeps paired_student_id untouched, so app pairing still works.
bool registerDevice()
{
  WiFiClientSecure client;
  client.setInsecure(); // prototype: skip certificate check
  HTTPClient http;

#ifdef DEVICE_SECRET
  // The register-device function checks our secret, sets status = connected
  // and answers with the same [{id, paired_student_id}] as the REST call.
  String url = String("https://") + SUPABASE_HOST + "/functions/v1/register-device";
  if (!http.begin(client, url))
    return false;
  http.addHeader("apikey", SUPABASE_KEY);
  http.addHeader("Authorization", String("Bearer ") + SUPABASE_KEY);
  http.addHeader("Content-Type", "application/json");
  http.addHeader("x-device-secret", DEVICE_SECRET);
  String body = String("{\"device_code\":\"") + DEVICE_CODE + "\"}";
#else
  String url = String("https://") + SUPABASE_HOST +
               "/rest/v1/devices?on_conflict=device_code&select=id,paired_student_id";
  if (!http.begin(client, url))
    return false;

  http.addHeader("apikey", SUPABASE_KEY);
  http.addHeader("Authorization", String("Bearer ") + SUPABASE_KEY);
  http.addHeader("Content-Type", "application/json");
  http.addHeader("Prefer", "resolution=merge-duplicates,return=representation");

  String body = String("{\"device_code\":\"") + DEVICE_CODE +
                "\",\"status\":\"connected\"}";
#endif
  int code = http.POST(body);
  String resp = http.getString();
  http.end();

  Serial.printf("[REG] HTTP %d: %s\n", code, resp.c_str());
  if (code < 200 || code >= 300)
    return false;

  JsonDocument doc;
  if (deserializeJson(doc, resp))
    return false;
  const char *id = doc[0]["id"];
  if (!id)
    return false;

  strlcpy(deviceId, id, sizeof(deviceId));
  const char *ps = doc[0]["paired_student_id"] | "";
  strlcpy(pairedStudent, ps, sizeof(pairedStudent));
  Serial.printf("[DEV] Paired to student: %s\n", pairedStudent[0] ? pairedStudent : "(none)");
  return true;
}

// ═════════════════════════════════════════════════════════════
// VOICE ANSWER (hold ANSWER → record → upload → grade)
// ═════════════════════════════════════════════════════════════

// ── Streaming recorder ────────────────────────────────────────
// micTask (core 0) fills the ring while micOn; the main loop sends it
// to the server at the same time. The ring only has to cover the ~1 s
// it takes to open the secure connection, so answers can be 15 s long.
int16_t *ring = nullptr;
size_t ringCap = 0;           // samples
volatile size_t ringHead = 0; // total samples written
volatile size_t ringTail = 0; // total samples sent
volatile bool micOn = false;
volatile bool ringOverflow = false;
volatile int32_t micPeak = 0;

void micTask(void *)
{
  int32_t raw[256];
  size_t br = 0;
  bool wasOn = false;
  int skip = 0;
  for (;;)
  {
    if (!micOn)
    {
      wasOn = false;
      vTaskDelay(pdMS_TO_TICKS(5));
      continue;
    }
    if (!wasOn)
    {
      wasOn = true;
      skip = 4; // drop ~60 ms of old DMA data / start-up noise
    }
    i2s_read(MIC_PORT, raw, sizeof(raw), &br, pdMS_TO_TICKS(50));
    if (skip > 0)
    {
      skip--;
      continue;
    }
    int count = br / 4;
    size_t head = ringHead;
    for (int i = 0; i < count; i++)
    {
      if (head - ringTail >= ringCap)
      {
        ringOverflow = true; // network too slow: drop the rest of this block
        break;
      }
      int32_t v = raw[i] >> MIC_SHIFT;
      if (v > 32767)
        v = 32767;
      if (v < -32768)
        v = -32768;
      ring[head % ringCap] = (int16_t)v;
      head++;
      if (abs(v) > micPeak)
        micPeak = abs(v);
    }
    __sync_synchronize(); // samples are in RAM before the head moves
    ringHead = head;
  }
}

void micInit()
{
  // Grab the biggest buffer we can (RING_SEC → ... → 1s)
  for (int sec = RING_SEC; sec >= 1 && !recBuf; sec--)
  {
    recCapacity = (size_t)SAMPLE_RATE * 2 * sec;
    recBuf = (uint8_t *)malloc(44 + recCapacity);
  }
  if (!recBuf)
  {
    Serial.println("[MIC] ERROR: not enough RAM for recording buffer");
    recCapacity = 0;
    return;
  }
  Serial.printf("[MIC] Buffer ready: %u ms max\n",
                (unsigned)(recCapacity * 1000 / (SAMPLE_RATE * 2)));

  i2s_config_t cfg = {};
  cfg.mode = (i2s_mode_t)(I2S_MODE_MASTER | I2S_MODE_RX);
  cfg.sample_rate = SAMPLE_RATE;
  cfg.bits_per_sample = I2S_BITS_PER_SAMPLE_32BIT;
  cfg.channel_format = MIC_CHANNEL;
  cfg.communication_format = I2S_COMM_FORMAT_STAND_I2S;
  cfg.intr_alloc_flags = ESP_INTR_FLAG_LEVEL1;
  cfg.dma_buf_count = 8;
  cfg.dma_buf_len = 256;
  cfg.use_apll = false;

  i2s_pin_config_t pins = {};
  pins.bck_io_num = MIC_SCK;
  pins.ws_io_num = MIC_WS;
  pins.data_out_num = I2S_PIN_NO_CHANGE;
  pins.data_in_num = MIC_SD;

  if (i2s_driver_install(MIC_PORT, &cfg, 0, NULL) != ESP_OK ||
      i2s_set_pin(MIC_PORT, &pins) != ESP_OK)
  {
    Serial.println("[MIC] ERROR: I2S init failed");
    return;
  }
  Serial.println("[MIC] INMP441 ready on I2S0");

#if STREAM_ANSWERS
  // The same RAM is used as a ring buffer while streaming
  ring = (int16_t *)(recBuf + 44);
  ringCap = recCapacity / 2;
  xTaskCreatePinnedToCore(micTask, "mic", 4096, NULL, 3, NULL, 0);
#endif
}

void writeWavHeader(uint8_t *h, uint32_t dataBytes)
{
  const uint32_t byteRate = SAMPLE_RATE * 2;
  auto w32 = [&](int o, uint32_t v)
  { h[o] = v; h[o + 1] = v >> 8; h[o + 2] = v >> 16; h[o + 3] = v >> 24; };
  auto w16 = [&](int o, uint16_t v)
  { h[o] = v; h[o + 1] = v >> 8; };
  memcpy(h, "RIFF", 4);
  w32(4, 36 + dataBytes);
  memcpy(h + 8, "WAVE", 4);
  memcpy(h + 12, "fmt ", 4);
  w32(16, 16);
  w16(20, 1); // PCM
  w16(22, 1); // mono
  w32(24, SAMPLE_RATE);
  w32(28, byteRate);
  w16(32, 2);
  w16(34, 16); // 16-bit
  memcpy(h + 36, "data", 4);
  w32(40, dataBytes);
}

// Records while ANSWER is held. Returns audio bytes captured.
size_t recordWhileHeld()
{
  int32_t raw[256];
  size_t bytesRead = 0;
  int16_t *out = (int16_t *)(recBuf + 44);
  size_t n = 0;
  size_t maxN = recCapacity / 2;
  int32_t peak = 0;

  PLAY(SND_REC_ON); // "I'm listening" — played BEFORE the mic starts
  i2s_zero_dma_buffer(MIC_PORT);
  for (int i = 0; i < 4; i++) // drop ~60ms of startup noise
    i2s_read(MIC_PORT, raw, sizeof(raw), &bytesRead, portMAX_DELAY);

  digitalWrite(PIN_LED, LOW); // LED off = recording
  Serial.println("[MIC] Recording... (release ANSWER to stop)");

  unsigned long relSince = 0;
  while (n < maxN)
  {
    // Stop only when released steadily (ignores noise spikes)
    if (!isDown(btnAnswer))
    {
      if (!relSince)
        relSince = millis();
      else if (millis() - relSince >= RELEASE_MS)
        break;
    }
    else
      relSince = 0;

    i2s_read(MIC_PORT, raw, sizeof(raw), &bytesRead, 100 / portTICK_PERIOD_MS);
    int count = bytesRead / 4;
    for (int i = 0; i < count && n < maxN; i++)
    {
      int32_t v = raw[i] >> MIC_SHIFT;
      if (v > 32767)
        v = 32767;
      if (v < -32768)
        v = -32768;
      out[n++] = (int16_t)v;
      if (abs(v) > peak)
        peak = abs(v);
    }
  }
  waitForRelease(btnAnswer); // buffer full: wait for release
  PLAY(SND_REC_OFF);         // "got it, checking.."
  digitalWrite(PIN_LED, chunkLen > 0 ? HIGH : LOW);

  Serial.printf("[MIC] Captured %u ms, peak level %d/32767%s\n",
                (unsigned)(n * 1000 / SAMPLE_RATE), peak,
                peak < 500 ? "  <-- very quiet! check wiring / MIC_CHANNEL" : "");
  return n * 2;
}

void finishAnswer(int code, const String &resp); // defined below
bool telemetryWindow(WiFiClientSecure *reuse, bool withClock); // v8.0, defined below
bool clockSyncOverdue(unsigned long limitMs);                   // v8.0, defined below

void uploadAnswer(size_t dataBytes)
{
  String wordId = curWordId; // the word being answered
  writeWavHeader(recBuf, dataBytes);
  // v7.4: the dots stay up (hold power) until the answer is graded

  // Free the realtime connection's memory for this upload.
  // It reconnects by itself ~1s later (see setReconnectInterval).
  rtPaused = true;
  wsClient.disconnect();
  delay(50);
  Serial.printf("[MEM] free %u, largest block %u\n",
                (unsigned)ESP.getFreeHeap(), (unsigned)ESP.getMaxAllocHeap());

  WiFiClientSecure client;
  client.setInsecure();
  HTTPClient http;
  http.setTimeout(20000);

  String url = String("https://") + SUPABASE_HOST +
               "/functions/v1/grade-answer?device=" + deviceId;
  if (wordId.length())
    url += "&sw=" + wordId;
  if (!http.begin(client, url))
  {
    Serial.println("[ANS] Could not start upload");
    rtPaused = false;
    PLAY(SND_ERROR);
    return;
  }
  http.addHeader("Authorization", String("Bearer ") + SUPABASE_KEY);
  http.addHeader("apikey", SUPABASE_KEY);
  http.addHeader("Content-Type", "audio/wav");
#ifdef DEVICE_SECRET
  http.addHeader("x-device-secret", DEVICE_SECRET);
#endif

  Serial.printf("[ANS] Uploading %u bytes...\n", (unsigned)(dataBytes + 44));
  int code = http.POST(recBuf, dataBytes + 44);
  String resp = http.getString();
  http.end();
  rtPaused = false; // a later drop is a real drop again

  finishAnswer(code, resp);
}

// One HTTP "chunk" (Transfer-Encoding: chunked)
bool sendChunk(WiFiClientSecure &c, const uint8_t *data, size_t len)
{
  char hdr[12];
  int h = snprintf(hdr, sizeof(hdr), "%X\r\n", (unsigned)len);
  if (c.write((const uint8_t *)hdr, h) != (size_t)h)
    return false;
  size_t off = 0;
  while (off < len)
  {
    size_t w = c.write(data + off, len - off);
    if (w == 0)
      return false;
    off += w;
  }
  return c.write((const uint8_t *)"\r\n", 2) == 2;
}

// Reads one line (without \r\n). Returns false on timeout / closed.
bool readLine(WiFiClientSecure &c, String &line, unsigned long deadline)
{
  line = "";
  while ((long)(deadline - millis()) > 0)
  {
    while (c.available())
    {
      char ch = c.read();
      if (ch == '\n')
      {
        line.trim();
        return true;
      }
      if (line.length() < 512)
        line += ch;
    }
    if (!c.connected())
      return line.length() > 0;
    coilSafetyTick(); // waiting for the grade can take a while
    delay(2);
  }
  return false;
}

// Reads the HTTP response; returns the status code (−1 on failure)
// v8.0: skipBlank = the connection was used before (keep-alive): skip the
// empty line a chunked response leaves behind. Off = exactly as in v7.9.
int readResponse(WiFiClientSecure &c, String &body, unsigned long timeoutMs, bool skipBlank = false)
{
  unsigned long deadline = millis() + timeoutMs;
  String line;
  if (!readLine(c, line, deadline))
    return -1;
  for (int i = 0; skipBlank && i < 3 && line.length() == 0; i++)
    if (!readLine(c, line, deadline))
      return -1;
  if (!line.startsWith("HTTP/"))
    return -1;
  int code = line.substring(9, 12).toInt();

  bool chunked = false;
  long contentLength = -1;
  while (readLine(c, line, deadline) && line.length() > 0)
  {
    String low = line;
    low.toLowerCase();
    if (low.startsWith("transfer-encoding:") && low.indexOf("chunked") > 0)
      chunked = true;
    else if (low.startsWith("content-length:"))
      contentLength = low.substring(15).toInt();
  }

  body = "";
  auto readN = [&](long n)
  {
    while (n > 0 && (long)(deadline - millis()) > 0)
    {
      if (c.available())
      {
        char ch = c.read();
        if (body.length() < 2048)
          body += ch;
        n--;
      }
      else if (!c.connected())
        break;
      else
      {
        coilSafetyTick();
        delay(2);
      }
    }
  };

  if (chunked)
  {
    while (readLine(c, line, deadline))
    {
      long n = strtol(line.c_str(), nullptr, 16);
      if (n <= 0)
        break;
      readN(n);
      readLine(c, line, deadline); // CRLF after the chunk
    }
  }
  else if (contentLength >= 0)
    readN(contentLength);
  else
    readN(4096); // until the server closes
  return code;
}

// After grading: play the result and decide what the dots do (v7.4).
//   correct            → dots drop (coils rest)
//   no_word / late     → dots drop (nothing to answer / teacher moved on)
//   wrong / review     → dots stay up, the student can try again
//   upload/server fail → dots stay up, the student can try again
// The heat budget and the 60 s timer may already have dropped them.
void finishAnswer(int code, const String &resp)
{
  Serial.printf("[ANS] HTTP %d: %s\n", code, resp.c_str());
  JsonDocument doc;
  if (code == 200 && !deserializeJson(doc, resp))
  {
    const char *result = doc["result"] | "?";
    const char *heard = doc["transcript"] | "";
    bool late = doc["late"] | false;
    Serial.printf("[ANS] >>> %s%s  (heard: \"%s\")\n", result, late ? " (late)" : "", heard);

    if (strcmp(result, "correct") == 0)
    {
      if (chunkLen > 0)
      {
        Serial.println("[ANS] Correct - dots down, coils rest");
        clearDisplay();
      }
      resultSoundMs = millis(); // v8.0: T11
      PLAY(SND_CORRECT);
      return;
    }
    resultSoundMs = millis(); // v8.0: T11
    if (strcmp(result, "wrong") == 0)
      PLAY(SND_WRONG);
    else if (strcmp(result, "review") == 0)
      PLAY(SND_REVIEW);
    else
      PLAY(SND_ERROR); // e.g. "no_word"

    if (chunkLen > 0 && (late || strcmp(result, "no_word") == 0))
    {
      Serial.println("[ANS] Word is no longer active - dots down");
      clearDisplay();
    }
    else if (chunkLen > 0)
      Serial.println("[ANS] Not correct - dots stay up, try again");
  }
  else
  {
    resultSoundMs = millis(); // v8.0: T11
    PLAY(SND_ERROR);          // upload / network / server problem
    if (chunkLen > 0)
      Serial.println("[ANS] Upload failed - dots stay up, try again");
  }
}

// v8.0: after an answer, queue what grade-answer can't know: release (T4),
// end of upload (T5) and the result sound (T11). answer_started too when
// grade-answer may never have seen the press (no HTTP 200), so the press
// still shows up (LT-08: answers without a verdict).
void queueAnswerTiming(const char *pressId, const char *sw, int64_t pressAt, uint8_t active,
                       unsigned long releaseMs, unsigned long uploadDoneMs, unsigned long resultMs,
                       bool startedToo)
{
  if (startedToo)
  {
    TItem s = tiNew(TI_STARTED);
    strlcpy(s.id, pressId, sizeof(s.id));
    strlcpy(s.sw, sw, sizeof(s.sw));
    s.t[0] = pressAt;
    s.active = active;
    tqPush(s);
  }
  TItem it = tiNew(TI_TIMING);
  strlcpy(it.id, pressId, sizeof(it.id));
  strlcpy(it.sw, sw, sizeof(it.sw));
  it.t[0] = releaseMs ? epochAt(releaseMs) : 0;
  it.t[1] = uploadDoneMs ? epochAt(uploadDoneMs) : 0;
  it.t[2] = resultMs ? epochAt(resultMs) : 0;
  it.active = active;
  tqPush(it);
}

// Hold ANSWER → record and upload at the same time → grade.
// v8.0: pressMs = when ANSWER went down (millis), for T1
void streamAnswer(unsigned long pressMs)
{
  String wordId = curWordId; // the word being answered
  // v8.0: this press (before anything else, so T1 is the press itself)
  char pressId[37];
  makeUuid(pressId);
  const int64_t pressAt = epochAt(pressMs); // T1 (0 = clock not set)
  const uint8_t active = activeDevices();
  unsigned long releaseMs = 0;
  PLAY(SND_REC_ON); // "I'm listening" — speak after the beep

  ringOverflow = false;
  micPeak = 0;
  ringTail = 0;
  ringHead = 0;
  micOn = true;
  unsigned long t0 = millis();
  digitalWrite(PIN_LED, LOW); // LED off = recording
  Serial.println("[MIC] Recording + streaming... (release ANSWER to stop)");

  // Release detection (steady release only — ignores noise spikes)
  unsigned long relSince = 0;
  bool released = false;
  auto checkRelease = [&]()
  {
    if (released)
      return true;
    if (!isDown(btnAnswer))
    {
      if (!relSince)
        relSince = millis();
      else if (millis() - relSince >= RELEASE_MS)
      {
        released = true;
        releaseMs = relSince; // v8.0: T4 = the moment it was let go
      }
    }
    else
      relSince = 0;
    return released;
  };

  // v7.4: the dots stay up (hold power) while the student answers. Commands
  // can't reach us during the upload, so coilSafetyTick() keeps the heat
  // budget and the 60 s timer running in here; finishAnswer() decides after.

  // Tell the app we're going quiet on purpose, then free the realtime
  // connection's memory for the upload (it reconnects by itself).
  // v8.0: the same message carries the press (press_id, press_at, word)
  const PressInfo pi = {pressId, pressAt, wordId.c_str(), false};
  trackPresence("answer", &pi);
  sendAlive("answer", &pi);
  delay(30);
  rtPaused = true;
  wsClient.disconnect();

  WiFiClientSecure client;
  client.setInsecure();
  client.setHandshakeTimeout(10);
  bool ok = client.connect(SUPABASE_HOST, 443);

  if (ok)
  {
    String pressHdr = String("x-press-id: ") + pressId + "\r\n";
    if (pressAt) // no clock: no x-press-at (grade-answer stores clock_synced = false)
      pressHdr += "x-press-at: " + i64s(pressAt) + "\r\n";
    String req = String("POST /functions/v1/grade-answer?device=") + deviceId +
                 (wordId.length() ? String("&sw=") + wordId : String("")) + " HTTP/1.1\r\n" +
                 "Host: " SUPABASE_HOST "\r\n"
                 "Authorization: Bearer " SUPABASE_KEY "\r\n"
                 "apikey: " SUPABASE_KEY "\r\n" DEVICE_SECRET_HEADER +
                 pressHdr + // v8.0: x-press-id / x-press-at
                 "Content-Type: audio/wav\r\n"
                 "Transfer-Encoding: chunked\r\n"
                 "Connection: keep-alive\r\n\r\n"; // v8.0: reused for telemetry after the result
    ok = client.print(req) == req.length();
    uint8_t wav[44];
    writeWavHeader(wav, (uint32_t)SAMPLE_RATE * 2 * MAX_ANSWER_SEC); // server fixes the sizes
    ok = ok && sendChunk(client, wav, sizeof(wav));
  }
  if (!ok)
    Serial.println("[ANS] Could not open the upload connection");

  // Send audio while recording, until released (or the time limit)
  bool hitLimit = false;
  while (true)
  {
    coilSafetyTick();
    if (micOn && (checkRelease() || millis() - t0 >= (unsigned long)MAX_ANSWER_SEC * 1000))
    {
      hitLimit = !released;
      if (hitLimit)
        releaseMs = millis(); // v8.0: T4 = the time limit
      micOn = false;
      delay(60); // let the mic task store its last block
    }
    size_t head = ringHead;
    __sync_synchronize();
    size_t avail = head - ringTail;
    if (avail == 0)
    {
      if (!micOn)
        break;
      delay(5);
      continue;
    }
    if (!ok)
    {
      ringTail = head; // nowhere to send: just keep the ring empty
      continue;
    }
    size_t idx = ringTail % ringCap;
    size_t n = avail;
    if (n > ringCap - idx)
      n = ringCap - idx; // up to the end of the ring
    if (n > 2048)
      n = 2048; // 4 KB per chunk
    ok = sendChunk(client, (const uint8_t *)(ring + idx), n * 2);
    ringTail += n;
    if (!ok)
      Serial.println("[ANS] Upload interrupted");
  }

  PLAY(SND_REC_OFF); // "got it, checking.."
  digitalWrite(PIN_LED, chunkLen > 0 ? HIGH : LOW);

  size_t samples = ringHead;
  unsigned long ms = (unsigned long)(samples * 1000ULL / SAMPLE_RATE);
  Serial.printf("[MIC] Captured %lu ms, peak level %d/32767%s%s%s\n", ms, (int)micPeak,
                micPeak < 500 ? "  <-- very quiet! check wiring / MIC_CHANNEL" : "",
                ringOverflow ? "  <-- network too slow, some audio dropped" : "",
                hitLimit ? "  (time limit reached)" : "");

  if (!ok)
  {
    client.stop();
    rtPaused = false; // a later drop is a real drop again
    resultSoundMs = millis(); // v8.0: T11 (the error sound)
    PLAY(SND_ERROR);
    // v8.0: the answer never reached the server: record it as lost (sent later)
    if (ms >= MIN_REC_MS)
      queueAnswerTiming(pressId, wordId.c_str(), pressAt, active, releaseMs, 0, resultSoundMs, true);
    lastAnswerEndAt = millis();
    return;
  }
  if (ms < MIN_REC_MS)
  {
    client.stop(); // abort the request — nothing to grade
    rtPaused = false;
    Serial.println("[ANS] Too short — hold ANSWER while speaking");
    PLAY(SND_ERROR);
    COUNT(taps); // v8.0
    lastAnswerEndAt = millis();
    return;
  }

  client.print("0\r\n\r\n"); // end of the chunked upload
  const unsigned long uploadDoneMs = millis(); // v8.0: T5
  COUNT(holds);                                // v8.0
  String resp;
  int code = readResponse(client, resp, 25000);
  finishAnswer(code, resp); // result sound (T11) — before any telemetry

  // v8.0: timing + counts, sent on the same connection while Realtime is
  // still closed for this answer (never delays the grade or its sound)
  queueAnswerTiming(pressId, wordId.c_str(), pressAt, active, releaseMs, uploadDoneMs, resultSoundMs, code != 200);
  queueCountsIfDirty();
  if (code > 0)
    telemetryWindow(&client, clockSyncOverdue(CLOCK_SYNC_AFTER_ANSWER_MS));
  client.stop();
  rtPaused = false;
  lastAnswerEndAt = millis();
}

void handleAnswerButton(unsigned long pressMs)
{
  if (!recBuf)
  {
    Serial.println("[ANS] Mic not available");
    PLAY(SND_ERROR);
  }
  else if (chunkLen == 0)
  {
    Serial.println("[ANS] No word on the display — nothing to answer");
    PLAY(SND_ERROR);
  }
#if STREAM_ANSWERS
  else
  {
    if (devState == PUNCHING)
    { // don't keep the coils at full power while the student answers
      oeHoldPower();
      devState = HOLDING;
    }
    streamAnswer(pressMs);
  }
#else
  else
  {
    unsigned long t0 = millis();
    size_t bytes = recordWhileHeld();
    if (millis() - t0 < MIN_REC_MS || bytes < (size_t)SAMPLE_RATE * 2 * MIN_REC_MS / 1000)
    {
      Serial.println("[ANS] Too short — hold ANSWER while speaking");
      PLAY(SND_ERROR);
    }
    else
    {
      uploadAnswer(bytes);
    }
  }
#endif
  waitForRelease(btnAnswer);
  btnAnswer.stable = btnAnswer.raw = RELEASED_LVL(btnAnswer); // re-arm cleanly
  ansIrqAt = 0; // presses (and bounces) during the answer are done with
  ansIrqBusy = false;
}

// ═════════════════════════════════════════════════════════════
// v8.0: TELEMETRY + CLOCK SYNC (device-telemetry v1)
// Only ever runs while the Realtime connection is closed (the ESP32 can't
// hold two secure connections): right after an answer, or in an idle
// window. Short timeouts; a failure backs off for a minute and never
// touches grading.
// ═════════════════════════════════════════════════════════════
#define TEL_CONNECT_S 5         // secure connection set-up
#define TEL_REPLY_MS 6000       // a batch reply
#define CLOCK_REPLY_MS 3000     // a clock sync reply
#define TEL_BACKOFF_MS 60000UL  // after a failure
#define TEL_MAX_TRIES 3         // then the batch is dropped
#define IDLE_QUIET_MS 8000UL    // idle window: no command for this long...
#define IDLE_QUEUE_IN_SESSION 10 // ...and no session running, unless this many items wait
#define IDLE_AFTER_ANSWER_MS 16000UL // ...and this long after an answer (the app
                                     // treats a rejoin < 15 s after one as "after an answer")
#define IDLE_MIN_GAP_MS 30000UL // at most one idle window per 30 s
#define IDLE_AFTER_CONNECT_MS 10000UL // after (re)connecting the app may re-send its word

bool clockSyncOverdue(unsigned long limitMs)
{
  return lastClockSyncAt == 0 || millis() - lastClockSyncAt >= limitMs;
}

// One POST to device-telemetry on an open connection (kept open after).
// Returns the HTTP status, −1 on a network failure.
int telemetryPost(WiFiClientSecure &c, const String &body, String &resp, unsigned long timeoutMs)
{
  String req = String("POST /functions/v1/device-telemetry?device=") + deviceId + " HTTP/1.1\r\n"
               "Host: " SUPABASE_HOST "\r\n"
               "Authorization: Bearer " SUPABASE_KEY "\r\n"
               "apikey: " SUPABASE_KEY "\r\n" DEVICE_SECRET_HEADER
               "Content-Type: application/json\r\n"
               "Connection: keep-alive\r\n"
               "Content-Length: " +
               String(body.length()) + "\r\n\r\n";
  if (c.print(req) != req.length() || c.print(body) != body.length())
    return -1;
  return readResponse(c, resp, timeoutMs, true);
}

// The connection of one telemetry window. It starts on the answer's own
// connection (reuse) when there is one. If the server has closed that one,
// even if the device hasn't noticed yet, the request fails at once and is
// sent again, once, on a new connection. Safe: every device-telemetry write
// can be repeated.
struct TelConn
{
  WiFiClientSecure *reuse = nullptr;
  WiFiClientSecure own;
  WiFiClientSecure *c = nullptr;

  bool openNew()
  {
    own.stop();
    own.setInsecure();
    own.setHandshakeTimeout(TEL_CONNECT_S);
    c = &own;
    return own.connect(SUPABASE_HOST, 443);
  }

  // retried = this request went over a new connection after the reused one
  // failed (its timing includes a handshake: a clock sample is thrown away)
  int post(const String &body, String &resp, unsigned long timeoutMs, bool &retried)
  {
    retried = false;
    if (!c && reuse && reuse->connected())
      c = reuse;
    else if (!c || !c->connected())
    {
      if (!openNew())
        return -1;
    }
    int code = telemetryPost(*c, body, resp, timeoutMs);
    if (code < 0 && c == reuse)
    {
      Serial.println("[TEL] The answer's connection was closed by the server - using a new one");
      retried = true;
      if (!openNew())
        return -1;
      code = telemetryPost(*c, body, resp, timeoutMs);
    }
    return code;
  }
};

// NTP-style clock sync with the server: CLOCK_SAMPLES round trips, t0
// taken after the connection is up. Every sample is sent (the server picks
// the lowest round trip, migration 31). If the device clock was never set
// (no NTP), the first reply sets it from the server's time.
// LT-01: nothing here is tuned to pass; the round trips are what they are.
// Returns false if no sample could be taken.
bool clockSyncRun(TelConn &tc)
{
  int got = 0;
  double bestRtt = -1, bestOff = 0;
  for (int attempt = 0; attempt < CLOCK_SAMPLES + 2 && got < CLOCK_SAMPLES; attempt++)
  {
    const unsigned long m0 = millis();
    const int64_t t0 = nowEpochMs();
    String body = String("{\"firmware_version\":\"" FW_VERSION "\",\"items\":[{\"type\":\"clock_sync\",\"t0\":") +
                  (t0 ? i64s(t0) : String("null")) + "}]}";
    String resp;
    bool retried;
    const int code = tc.post(body, resp, CLOCK_REPLY_MS, retried);
    const int64_t t3 = nowEpochMs();
    const unsigned long m3 = millis();
    if (code != 200)
    {
      Serial.printf("[CLK] Server sync failed (HTTP %d)\n", code);
      break;
    }
    if (retried)
      continue; // its round trip includes a new connection: not a fair sample
    JsonDocument d;
    if (deserializeJson(d, resp))
      break;
    const int64_t t1 = d["clock"]["t1"] | (int64_t)0;
    const int64_t t2 = d["clock"]["t2"] | (int64_t)0;
    if (t1 <= 0 || t2 < t1)
      break;
    if (!t0)
    { // no NTP yet: take the server's time (best guess: half the round trip)
      const int64_t est = t2 + ((int64_t)(m3 - m0) - (t2 - t1)) / 2;
      struct timeval tv;
      tv.tv_sec = (time_t)(est / 1000);
      tv.tv_usec = (suseconds_t)((est % 1000) * 1000);
      settimeofday(&tv, nullptr);
      clockFromServer = true;
      Serial.println("[CLK] No NTP yet - clock set from the server's time");
      continue;
    }
    const double off = ((double)(t1 - t0) + (double)(t2 - t3)) / 2.0; // server − device
    const double rtt = (double)(t3 - t0) - (double)(t2 - t1);
    Serial.printf("[CLK] Sample %d: offset %.1f ms, round trip %.0f ms (error +/- %.0f ms)\n",
                  got + 1, off, rtt, rtt / 2);
    TItem it = tiNew(TI_CLOCK);
    it.t[0] = t0;
    it.t[1] = t1;
    it.t[2] = t2;
    it.t[3] = t3;
    tqPush(it);
    if (bestRtt < 0 || rtt < bestRtt)
    {
      bestRtt = rtt;
      bestOff = off;
    }
    got++;
  }
  if (got)
  {
    clockOffsetMs = bestOff;
    clockRttMs = bestRtt;
    lastClockSyncAt = millis();
    if (!lastClockSyncAt)
      lastClockSyncAt = 1;
    clockSyncDue = false;
    Serial.printf("[CLK] Server sync: offset %.1f ms, best round trip %.0f ms of %d (clock from %s)\n",
                  bestOff, bestRtt, got, ntpSynced ? "NTP" : clockFromServer ? "the server" : "?");
  }
  return got > 0;
}

void tiToJson(JsonObject o, const TItem &it)
{
  const bool press = it.type == TI_STARTED || it.type == TI_TIMING;
  switch (it.type)
  {
  case TI_STARTED:
    o["type"] = "answer_started";
    o["press_id"] = it.id;
    if (it.t[0])
      o["press_at"] = it.t[0];
    o["firmware_version"] = FW_VERSION;
    break;
  case TI_TIMING:
    o["type"] = "answer_timing";
    o["press_id"] = it.id;
    if (it.t[0])
      o["release_at"] = it.t[0];
    if (it.t[1])
      o["upload_done_at"] = it.t[1];
    if (it.t[2])
      o["device_result_at"] = it.t[2];
    break;
  case TI_COUNTS:
    o["type"] = "button_counts";
    o["session_word_id"] = it.sw;
    o["next_presses"] = it.n[0];
    o["back_presses"] = it.n[1];
    o["edge_presses"] = it.n[2];
    o["page_changes"] = it.n[3];
    o["answer_taps"] = it.n[4];
    o["answer_holds"] = it.n[5];
    return;
  case TI_COMMAND:
    o["type"] = "command_timing";
    o["command_id"] = it.id;
    if (it.t[0])
      o["device_received_at"] = it.t[0];
    if (it.t[1])
      o["displayed_at"] = it.t[1];
    break;
  case TI_CLOCK:
    o["type"] = "clock_sync_result";
    o["t0"] = it.t[0];
    o["t1"] = it.t[1];
    o["t2"] = it.t[2];
    o["t3"] = it.t[3];
    return;
  }
  if (press && it.sw[0])
    o["session_word_id"] = it.sw; // lets device-telemetry create the press if grade-answer never saw it
  if (it.rssi)
    o["rssi_dbm"] = (int)it.rssi;
  if (it.active)
    o["active_devices"] = (int)it.active;
  if (press && it.rtt >= 0)
  {
    o["clock_offset_ms"] = roundf(it.offset * 10) / 10;
    o["clock_rtt_ms"] = roundf(it.rtt);
  }
  if (press && !it.synced)
    o["clock_synced"] = false;
}

// Sends the whole queue as one batch (≤ 32 items; device-telemetry takes 50).
// Returns false if it should back off.
bool telemetrySendQueue(TelConn &tc)
{
  if (tqLen == 0 && !droppedCmd && !droppedOther)
    return true;
  const int count = tqLen;
  String body;
  {
    JsonDocument doc;
    doc["firmware_version"] = FW_VERSION;
    if (droppedCmd || droppedOther)
    { // items the full queue had to drop (not stored by device-telemetry v1)
      doc["dropped"]["command_timing"] = droppedCmd;
      doc["dropped"]["other"] = droppedOther;
    }
    JsonArray items = doc["items"].to<JsonArray>();
    for (int i = 0; i < count; i++)
      tiToJson(items.add<JsonObject>(), tq[i]);
    serializeJson(doc, body);
  }
  String resp;
  bool retried;
  const int code = tc.post(body, resp, TEL_REPLY_MS, retried);
  body = "";
  auto dropSent = [&]()
  {
    memmove(&tq[0], &tq[count], (tqLen - count) * sizeof(TItem));
    tqLen -= count;
    tqTries = 0;
  };
  if (code == 200)
  {
    int refused = 0;
    JsonDocument r;
    if (!deserializeJson(r, resp))
      for (JsonObject x : r["results"].as<JsonArray>())
        if (!(x["ok"] | false))
        {
          refused++;
          Serial.printf("[TEL] Item %d (%s) refused: %s\n", (int)(x["i"] | -1),
                        (const char *)(x["type"] | "?"), (const char *)(x["error"] | "?"));
        }
    dropSent(); // refused items are not sent again (bad data / not this device's)
    droppedCmd = droppedOther = 0;
    Serial.printf("[TEL] Sent %d item(s), %d refused\n", count, refused);
    return true;
  }
  if (code >= 400 && code < 500)
  { // refused as a whole (e.g. 403 device secret): sending again won't help
    Serial.printf("[TEL] Batch refused (HTTP %d) - %d item(s) dropped: %s\n", code, count, resp.c_str());
    dropSent();
    return false;
  }
  // 503 (a database write failed) or no answer: try again later
  if (++tqTries >= TEL_MAX_TRIES)
  {
    Serial.printf("[TEL] Batch failed %d times (HTTP %d) - %d item(s) dropped\n", tqTries, code, count);
    dropSent();
  }
  else
    Serial.printf("[TEL] Batch not sent (HTTP %d) - will try again\n", code);
  return false;
}

// A telemetry window: optional clock sync, then the queue. reuse = an
// open connection to the same host (the answer's), else a new one.
bool telemetryWindow(WiFiClientSecure *reuse, bool withClock)
{
  if (telFailedAt && millis() - telFailedAt < TEL_BACKOFF_MS)
    return false; // failed recently: not now
  const bool queued = tqLen || droppedCmd || droppedOther;
  if (!queued && !withClock)
    return true;
  if (WiFi.status() != WL_CONNECTED)
    return false;

  const unsigned long start = millis();
  TelConn tc;
  tc.reuse = reuse;
  const bool clockOk = withClock ? clockSyncRun(tc) : true;
  bool ok = telemetrySendQueue(tc); // nothing queued = ok without sending
  if (!queued && !clockOk)
    ok = false; // a clock sync alone that failed: back off too
  if (!ok)
    Serial.println("[TEL] Telemetry not sent - trying again later");
  tc.own.stop(); // the answer's connection (reuse) is closed by its owner
  telFailedAt = ok ? 0 : (millis() ? millis() : 1);
  Serial.printf("[TEL] Window %lu ms%s\n", millis() - start, ok ? "" : " (failed, backing off 60 s)");
  return ok;
}

// Idle window from loop(): no dots up, no command for 8 s, and either no
// session running (paused, finished, or none since boot) or at least 10
// items waiting. In a running session the answers' own windows normally
// carry everything, so a word sent by the teacher is rarely at risk.
// Announced like an answer ("busy"), so the app doesn't re-send a word
// that the device dropped on purpose (e.g. after a correct answer).
void idleTelemetryTick(unsigned long now)
{
  const bool clockWanted = clockSyncDue || clockSyncOverdue(CLOCK_SYNC_EVERY_MS);
  if (!tqLen && !droppedCmd && !droppedOther && !clockWanted)
    return;
  if (sessionRunning && tqLen < IDLE_QUEUE_IN_SESSION)
    return;
  if (!wsConnected || !cmdReady || !presenceReady || rtPaused || ptest.active)
    return;
  if (chunkLen > 0 || energized) // NEVER while dots are up
    return;
  if (now - lastCmdAt < IDLE_QUIET_MS || now - wsUpAt < IDLE_AFTER_CONNECT_MS)
    return;
  if (lastAnswerEndAt && now - lastAnswerEndAt < IDLE_AFTER_ANSWER_MS)
    return;
  if (lastIdleFlushAt && now - lastIdleFlushAt < IDLE_MIN_GAP_MS)
    return;
  if (telFailedAt && now - telFailedAt < TEL_BACKOFF_MS)
    return;
  if (WiFi.status() != WL_CONNECTED)
    return;
  lastIdleFlushAt = now;
  Serial.printf("[TEL] Idle window: %d item(s)%s%s\n", tqLen, clockWanted ? " + clock sync" : "",
                sessionRunning ? " (session running, queue full enough)" : "");
  trackPresence("sync");
  sendAlive("sync");
  delay(30);
  rtPaused = true; // planned: keep everything, reconnect after
  wsClient.disconnect();
  delay(50);
  telemetryWindow(nullptr, clockWanted);
  rtPaused = false; // Realtime reconnects by itself (wsClient.loop)
}

// ═════════════════════════════════════════════════════════════
// v8.0: LATENCY TEST ANSWER (admin only, Latency Test Mode)
// The clip comes from the private latency-clips bucket (signed URL), is
// kept in LittleFS on the existing "spiffs" partition (no partition change),
// and is streamed to grade-answer at real-time speed, exactly like a held
// ANSWER: same request, same result sound, same dots behaviour after.
// ═════════════════════════════════════════════════════════════
#define CLIP_DIR "/clips"
#define CLIP_MAX_DATA (5UL * SAMPLE_RATE * 2) // 5 s, 16 kHz mono 16-bit
#define CLIP_MAX_FILE (CLIP_MAX_DATA + 4096)  // + header and extra chunks
#define CLIP_MAX_FILES 8
#define CLIP_URL_PREFIX "https://" SUPABASE_HOST "/storage/v1/object/sign/latency-clips/"

bool clipIdOk(const char *s)
{
  size_t n = strlen(s);
  if (n == 0 || n > 40)
    return false;
  for (size_t i = 0; i < n; i++)
    if (!isalnum((unsigned char)s[i]) && s[i] != '-' && s[i] != '_')
      return false;
  return true;
}

// Clips are /clips/<8-digit sequence>_<clip id>.wav (lowest = oldest).
// Returns the path of clip `id` ("" = not cached); counts the clips.
String clipFind(const char *id, int &count, String &oldest, uint32_t &nextSeq)
{
  String found;
  count = 0;
  oldest = "";
  nextSeq = 1;
  uint32_t oldestSeq = UINT32_MAX;
  File dir = LittleFS.open(CLIP_DIR);
  if (!dir || !dir.isDirectory())
  {
    LittleFS.mkdir(CLIP_DIR);
    return found;
  }
  for (File f = dir.openNextFile(); f; f = dir.openNextFile())
  {
    String name = f.name();
    f.close();
    int slash = name.lastIndexOf('/');
    if (slash >= 0)
      name = name.substring(slash + 1);
    if (name.length() < 14 || name.charAt(8) != '_' || !name.endsWith(".wav"))
      continue;
    const uint32_t seq = (uint32_t)name.substring(0, 8).toInt();
    const String cid = name.substring(9, name.length() - 4);
    count++;
    if (seq >= nextSeq)
      nextSeq = seq + 1;
    if (seq < oldestSeq)
    {
      oldestSeq = seq;
      oldest = String(CLIP_DIR "/") + name;
    }
    if (cid == id)
      found = String(CLIP_DIR "/") + name;
  }
  dir.close();
  return found;
}

// A 16 kHz mono 16-bit PCM WAV of 0.1–5 s: where its samples are
bool clipParse(File &f, uint32_t &dataOff, uint32_t &dataLen)
{
  auto u16 = [](const uint8_t *p) { return (uint16_t)(p[0] | p[1] << 8); };
  auto u32 = [](const uint8_t *p) { return (uint32_t)p[0] | (uint32_t)p[1] << 8 | (uint32_t)p[2] << 16 | (uint32_t)p[3] << 24; };
  uint8_t h[12];
  const uint32_t size = f.size();
  f.seek(0);
  if (f.read(h, 12) != 12 || memcmp(h, "RIFF", 4) != 0 || memcmp(h + 8, "WAVE", 4) != 0)
    return false;
  bool fmtOk = false;
  uint32_t pos = 12;
  while (pos + 8 <= size)
  {
    uint8_t c[8];
    f.seek(pos);
    if (f.read(c, 8) != 8)
      return false;
    const uint32_t len = u32(c + 4);
    pos += 8;
    if (memcmp(c, "fmt ", 4) == 0)
    {
      uint8_t fm[16];
      if (len < 16 || f.read(fm, 16) != 16)
        return false;
      fmtOk = u16(fm) == 1 && u16(fm + 2) == 1 && u32(fm + 4) == SAMPLE_RATE && u16(fm + 14) == 16;
      if (!fmtOk)
      {
        Serial.printf("[TEST] Clip is format %u, %u channel(s), %u Hz, %u-bit: needs PCM, mono, 16000 Hz, 16-bit\n",
                      u16(fm), u16(fm + 2), (unsigned)u32(fm + 4), u16(fm + 14));
        return false;
      }
    }
    else if (memcmp(c, "data", 4) == 0)
    {
      if (!fmtOk)
        return false;
      dataOff = pos;
      dataLen = len > size - pos ? size - pos : len;
      dataLen &= ~1u;
      return dataLen >= SAMPLE_RATE * 2 / 10 && dataLen <= CLIP_MAX_DATA;
    }
    pos += len + (len & 1);
  }
  return false;
}

// Downloads clip `id` into LittleFS (Realtime must be closed). Makes room
// first: at most CLIP_MAX_FILES clips, oldest removed.
bool clipDownload(const String &url, const char *id, String &path)
{
  int count;
  String oldest;
  uint32_t seq;
  clipFind(id, count, oldest, seq);
  while (count > 0 && (count >= CLIP_MAX_FILES ||
                       LittleFS.totalBytes() - LittleFS.usedBytes() < CLIP_MAX_FILE + 8192))
  {
    Serial.printf("[TEST] Removing the oldest clip %s\n", oldest.c_str());
    LittleFS.remove(oldest);
    clipFind(id, count, oldest, seq);
  }

  // Short timeouts: http.GET() blocks without feeding the loop watchdog (30 s)
  WiFiClientSecure c;
  c.setInsecure();
  c.setHandshakeTimeout(5);
  HTTPClient http;
  http.setConnectTimeout(5000);
  http.setTimeout(5000);
  wdtFeed();
  if (!http.begin(c, url))
    return false;
  const int code = http.GET();
  const int len = http.getSize();
  if (code != 200 || len < 44 || len > (int)CLIP_MAX_FILE)
  {
    Serial.printf("[TEST] Clip download refused: HTTP %d, %d bytes (max %u)\n", code, len, (unsigned)CLIP_MAX_FILE);
    http.end();
    return false;
  }
  File f = LittleFS.open(CLIP_DIR "/tmp.wav", "w");
  if (!f)
  {
    http.end();
    return false;
  }
  WiFiClient *s = http.getStreamPtr();
  uint8_t buf[1024];
  int got = 0;
  const unsigned long deadline = millis() + 20000;
  while (got < len && (long)(deadline - millis()) > 0)
  {
    const int av = s->available();
    if (av > 0)
    {
      const int n = s->read(buf, av > (int)sizeof(buf) ? sizeof(buf) : av);
      if (n > 0)
      {
        if (f.write(buf, n) != (size_t)n)
          break;
        got += n;
      }
    }
    else if (!http.connected())
      break;
    else
    {
      coilSafetyTick();
      delay(2);
    }
  }
  f.close();
  http.end();
  if (got != len)
  {
    Serial.printf("[TEST] Clip download incomplete (%d of %d bytes)\n", got, len);
    LittleFS.remove(CLIP_DIR "/tmp.wav");
    return false;
  }
  uint32_t off, dl;
  File t = LittleFS.open(CLIP_DIR "/tmp.wav", "r");
  const bool wavOk = t && clipParse(t, off, dl);
  if (t)
    t.close();
  if (!wavOk)
  {
    Serial.println("[TEST] Clip is not a 16 kHz mono 16-bit PCM WAV of 0.1-5 s - not kept");
    LittleFS.remove(CLIP_DIR "/tmp.wav");
    return false;
  }
  char name[80];
  snprintf(name, sizeof(name), CLIP_DIR "/%08u_%s.wav", (unsigned)seq, id);
  if (!LittleFS.rename(CLIP_DIR "/tmp.wav", name))
    return false;
  path = name;
  Serial.printf("[TEST] Clip saved: %s (%d bytes, %u ms)\n", name, len, (unsigned)(dl / 2 * 1000 / SAMPLE_RATE));
  return true;
}

void runLatencyTest()
{
  PendingTest t = ptest;
  ptest.active = false;
  ptest.url = "";
  Serial.printf("\n[TEST] Latency test answer: clip '%s'\n", t.clipId);
  const uint8_t active = activeDevices();
  unsigned long t1Ms = 0, t4Ms = 0, t5Ms = 0;
  int64_t pressAt = 0;
  int code = -1;
  String resp;

  bool ok = clipIdOk(t.clipId) && t.url.startsWith(CLIP_URL_PREFIX);
  if (!ok)
    Serial.println("[TEST] Bad clip id, or the URL isn't a latency-clips signed URL - not run");

  if (devState == PUNCHING)
  { // as for an answer: no full power while busy
    oeHoldPower();
    devState = HOLDING;
  }
  // Like an answer: tell the app we're going quiet on purpose, close Realtime
  const PressInfo pi = {t.pressId, 0, t.sw, true};
  trackPresence("answer", &pi);
  sendAlive("answer", &pi);
  delay(30);
  rtPaused = true;
  wsClient.disconnect();
  delay(50);

  if (t.cmdId[0])
  { // C3 of the test command (no dots for it)
    TItem it = tiNew(TI_COMMAND);
    strlcpy(it.id, t.cmdId, sizeof(it.id));
    it.t[0] = epochAt(t.rxMs);
    it.active = active;
    tqPush(it);
  }

  File f;
  uint32_t dataOff = 0, dataLen = 0;
  String path;
  bool fsOn = false;
  if (ok)
  {
    fsOn = ok = LittleFS.begin(true); // formats the partition the first time
    if (!ok)
      Serial.println("[TEST] LittleFS didn't start");
  }
  if (ok)
  {
    int count;
    String oldest;
    uint32_t seq;
    path = clipFind(t.clipId, count, oldest, seq);
    if (path.length())
      Serial.printf("[TEST] Clip cached: %s\n", path.c_str());
    else
    {
      Serial.println("[TEST] Downloading the clip...");
      ok = clipDownload(t.url, t.clipId, path);
    }
  }
  if (ok)
  {
    f = LittleFS.open(path, "r");
    ok = f && clipParse(f, dataOff, dataLen);
    if (!ok)
    {
      Serial.println("[TEST] Cached clip unreadable - removed");
      if (f)
        f.close();
      LittleFS.remove(path);
    }
  }

  WiFiClientSecure client;
  if (ok)
  {
    client.setInsecure();
    client.setHandshakeTimeout(10);
    ok = client.connect(SUPABASE_HOST, 443);
    if (!ok)
      Serial.println("[TEST] Could not open the upload connection");
  }
  if (ok)
  {
    t1Ms = millis(); // T1: streaming starts
    pressAt = epochAt(t1Ms);
    String pressHdr = String("x-press-id: ") + t.pressId + "\r\n";
    if (pressAt)
      pressHdr += "x-press-at: " + i64s(pressAt) + "\r\n";
    String req = String("POST /functions/v1/grade-answer?device=") + deviceId +
                 (t.sw[0] ? String("&sw=") + t.sw : String("")) + " HTTP/1.1\r\n" +
                 "Host: " SUPABASE_HOST "\r\n"
                 "Authorization: Bearer " SUPABASE_KEY "\r\n"
                 "apikey: " SUPABASE_KEY "\r\n" DEVICE_SECRET_HEADER +
                 pressHdr +
                 "Content-Type: audio/wav\r\n"
                 "Transfer-Encoding: chunked\r\n"
                 "Connection: keep-alive\r\n\r\n";
    ok = client.print(req) == req.length();
    uint8_t wav[44];
    writeWavHeader(wav, (uint32_t)SAMPLE_RATE * 2 * MAX_ANSWER_SEC); // as for a real answer
    ok = ok && sendChunk(client, wav, sizeof(wav));
  }
  if (ok)
  {
    // Real time: each 4 KB (128 ms of audio) goes once it would have been
    // recorded, as the mic path does. The recording buffer is free now.
    uint8_t *buf = recBuf ? recBuf + 44 : (uint8_t *)malloc(4096);
    if (!buf)
      ok = false;
    f.seek(dataOff);
    uint32_t sent = 0;
    while (ok && sent < dataLen)
    {
      const uint32_t n = dataLen - sent < 4096 ? dataLen - sent : 4096;
      const unsigned long due = t1Ms + (unsigned long)((uint64_t)(sent + n) / 2 * 1000 / SAMPLE_RATE);
      while ((long)(millis() - due) < 0)
      {
        coilSafetyTick();
        delay(2);
      }
      if (f.read(buf, n) != n)
      {
        ok = false;
        break;
      }
      ok = sendChunk(client, buf, n);
      sent += n;
    }
    if (buf && !recBuf)
      free(buf);
    t4Ms = t1Ms + (unsigned long)((uint64_t)dataLen / 2 * 1000 / SAMPLE_RATE); // the "release"
    if (!ok)
      Serial.println("[TEST] Upload interrupted");
  }
  if (f)
    f.close();
  if (fsOn)
    LittleFS.end(); // give its memory back

  if (ok)
  {
    PLAY(SND_REC_OFF);         // as after a real answer ("got it, checking..")
    client.print("0\r\n\r\n"); // end of the chunked upload
    t5Ms = millis();
    code = readResponse(client, resp, 25000);
    finishAnswer(code, resp); // result sound (T11) and dots, as for a real answer
  }
  else
  {
    client.stop();
    resultSoundMs = millis();
    PLAY(SND_ERROR);
  }

  // Test answers don't count in the button counters
  queueAnswerTiming(t.pressId, t.sw, pressAt, active, t4Ms, t5Ms, resultSoundMs, code != 200);
  telemetryWindow(code > 0 ? &client : nullptr, clockSyncOverdue(CLOCK_SYNC_AFTER_ANSWER_MS));
  client.stop();
  rtPaused = false;
  lastAnswerEndAt = millis();
  ansIrqAt = 0; // presses during the test are done with
  ansIrqBusy = false;
  if (t1Ms)
    Serial.printf("[TEST] Done: clip %lu ms, T1 to result sound %lu ms (HTTP %d)\n",
                  t4Ms - t1Ms, resultSoundMs - t1Ms, code);
}

// ═════════════════════════════════════════════════════════════
// WI-FI (saved network → defaults → setup page; never gives up)
// ═════════════════════════════════════════════════════════════

bool waitForWiFi(unsigned long ms)
{
  unsigned long t0 = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - t0 < ms)
  {
    wdtFeed();
    delay(250);
    Serial.print(".");
  }
  Serial.println();
  return WiFi.status() == WL_CONNECTED;
}

// Try one network WITHOUT overwriting the saved one
bool tryNetwork(const char *ssid, const char *pass)
{
  Serial.printf("[WiFi] Trying '%s'", ssid);
  WiFi.persistent(false);
  WiFi.begin(ssid, pass);
  bool ok = waitForWiFi(WIFI_TRY_MS);
  WiFi.persistent(true);
  if (!ok)
    WiFi.disconnect();
  return ok;
}

// ── Wi-Fi sharing over ESP-NOW (v7.6) ─────────────────────────
// Asker (no working network): sweeps channels 1-13 broadcasting "DOTQ".
// Giver (connected): answers "DOTA" with its network, AES-128-CTR encrypted
// with SHARE_KEY, sent only to the asker. ESP-NOW is only used for this
// hand-over; everything else still goes over Wi-Fi to Supabase.
#ifndef SHARE_KEY
#define SHARE_KEY "BrailleDOTS-2026" // 16 characters. Override in include/secrets.h (same on every device)
#endif
#define WIFI_SHARING 1             // 0 = never ask / never give
#define SHARE_ASK_MS 30000UL       // how long an asker keeps asking
#define SHARE_CH_WAIT_MS 150       // wait for an answer on each channel
#define SHARE_GIVE_GAP_MS 2000     // a giver answers at most once per 2 s

struct __attribute__((packed)) ShareReq
{
  char magic[4]; // "DOTQ"
  uint8_t ver;
  char code[12]; // asker's DEVICE_CODE (for the log)
  uint32_t nonce;
};
struct __attribute__((packed)) ShareResp
{
  char magic[4]; // "DOTA"
  uint8_t ver;
  char code[12]; // giver's DEVICE_CODE
  uint32_t nonce; // the asker's nonce
  uint8_t iv[16];
  uint8_t data[4 + 33 + 65]; // encrypted: "DOTS" + ssid[33] + pass[65]
};

const uint8_t SHARE_BCAST[6] = {0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF};
const Note SND_SHARE_ASK[] = {{880, 80, SINE, false}, {0, 60, SINE, false}, {1320, 80, SINE, false}};

volatile bool shareReqPending = false; // giver: a request is waiting for loop()
uint8_t shareReqMac[6];
uint32_t shareReqNonce = 0;
char shareReqCode[13] = "";
volatile bool shareGotCreds = false; // asker: an answer arrived
uint32_t shareMyNonce = 0;
char shareSsid[33] = "";
char sharePass[65] = "";
bool shareReady = false;
unsigned long lastShareAt = 0;

void shareCrypt(const uint8_t iv[16], const uint8_t *in, uint8_t *out, size_t n)
{
  uint8_t key[16] = {0};
  const char *k = SHARE_KEY;
  for (int i = 0; i < 16 && k[i]; i++)
    key[i] = (uint8_t)k[i];
  mbedtls_aes_context ctx;
  mbedtls_aes_init(&ctx);
  mbedtls_aes_setkey_enc(&ctx, key, 128);
  uint8_t ctr[16], block[16];
  memcpy(ctr, iv, 16);
  size_t off = 0;
  mbedtls_aes_crypt_ctr(&ctx, n, &off, ctr, block, in, out); // CTR: same call decrypts
  mbedtls_aes_free(&ctx);
}

// Runs in the Wi-Fi task: copy what's needed, do the rest in loop()
void onShareRecv(const uint8_t *mac, const uint8_t *data, int len)
{
  if (len == (int)sizeof(ShareReq) && memcmp(data, "DOTQ", 4) == 0)
  {
    if (shareReqPending)
      return;
    const ShareReq *q = (const ShareReq *)data;
    memcpy(shareReqMac, mac, 6);
    shareReqNonce = q->nonce;
    memcpy(shareReqCode, q->code, 12);
    shareReqCode[12] = '\0';
    shareReqPending = true;
  }
  else if (len == (int)sizeof(ShareResp) && memcmp(data, "DOTA", 4) == 0 && !shareGotCreds)
  {
    const ShareResp *a = (const ShareResp *)data;
    if (a->nonce != shareMyNonce)
      return; // an answer to someone else
    uint8_t plain[sizeof(a->data)];
    shareCrypt(a->iv, a->data, plain, sizeof(plain));
    if (memcmp(plain, "DOTS", 4) != 0)
      return; // different SHARE_KEY
    memcpy(shareSsid, plain + 4, 33);
    shareSsid[32] = '\0';
    memcpy(sharePass, plain + 37, 65);
    sharePass[64] = '\0';
    memset(plain, 0, sizeof(plain));
    if (shareSsid[0])
      shareGotCreds = true;
  }
}

// Giver: start listening once connected (called at the end of connectWiFi)
void shareBegin()
{
#if WIFI_SHARING
  esp_now_deinit();
  if (esp_now_init() != ESP_OK)
  {
    Serial.println("[SHARE] ESP-NOW didn't start - sharing off");
    shareReady = false;
    return;
  }
  esp_now_register_recv_cb(onShareRecv);
  WiFi.setSleep(false); // with modem sleep on, requests can be missed
  shareReady = true;
  Serial.println("[SHARE] Ready to share this Wi-Fi with nearby DOTS devices");
#endif
}

// Giver: answer a waiting request (from loop())
void shareTick()
{
  if (!shareReqPending)
    return;
  if (!shareReady || WiFi.status() != WL_CONNECTED || millis() - lastShareAt < SHARE_GIVE_GAP_MS)
  {
    shareReqPending = false;
    return;
  }
  lastShareAt = millis();

  ShareResp a;
  memset(&a, 0, sizeof(a));
  memcpy(a.magic, "DOTA", 4);
  a.ver = 1;
  strncpy(a.code, DEVICE_CODE, sizeof(a.code));
  a.nonce = shareReqNonce;
  for (int i = 0; i < 16; i += 4)
  {
    uint32_t r = esp_random();
    memcpy(a.iv + i, &r, 4);
  }
  uint8_t plain[sizeof(a.data)];
  memset(plain, 0, sizeof(plain));
  memcpy(plain, "DOTS", 4);
  String ssid = WiFi.SSID();
  String pass = WiFi.psk();
  strncpy((char *)plain + 4, ssid.c_str(), 32);
  strncpy((char *)plain + 37, pass.c_str(), 64);
  shareCrypt(a.iv, plain, a.data, sizeof(plain));
  memset(plain, 0, sizeof(plain));

  esp_now_peer_info_t peer;
  memset(&peer, 0, sizeof(peer));
  memcpy(peer.peer_addr, shareReqMac, 6);
  peer.channel = 0; // the channel we're on (the router's)
  peer.ifidx = WIFI_IF_STA;
  peer.encrypt = false;
  if (!esp_now_is_peer_exist(shareReqMac))
    esp_now_add_peer(&peer);
  esp_err_t e = esp_now_send(shareReqMac, (const uint8_t *)&a, sizeof(a));
  delay(30); // let it go out before removing the peer
  esp_now_del_peer(shareReqMac);
  Serial.printf("[SHARE] Sent Wi-Fi '%s' to %s (%s)\n", ssid.c_str(),
                shareReqCode[0] ? shareReqCode : "a DOTS device", e == ESP_OK ? "ok" : "send failed");
  shareReqPending = false;
}

// Asker: try to get a network from a nearby DOTS device. Saves it on success.
bool askNeighbours()
{
#if WIFI_SHARING
  Serial.printf("[SHARE] Asking nearby DOTS devices for their Wi-Fi (up to %lu s)...\n",
                SHARE_ASK_MS / 1000);
  PLAY(SND_SHARE_ASK);
  WiFi.persistent(false);
  WiFi.disconnect();
  delay(100);
  esp_now_deinit();
  if (esp_now_init() != ESP_OK)
  {
    Serial.println("[SHARE] ESP-NOW didn't start");
    WiFi.persistent(true);
    return false;
  }
  esp_now_register_recv_cb(onShareRecv);
  esp_now_peer_info_t peer;
  memset(&peer, 0, sizeof(peer));
  memcpy(peer.peer_addr, SHARE_BCAST, 6);
  peer.channel = 0; // whichever channel we've switched to
  peer.ifidx = WIFI_IF_STA;
  peer.encrypt = false;
  esp_now_add_peer(&peer);

  shareGotCreds = false;
  shareMyNonce = esp_random();
  ShareReq q;
  memset(&q, 0, sizeof(q));
  memcpy(q.magic, "DOTQ", 4);
  q.ver = 1;
  strncpy(q.code, DEVICE_CODE, sizeof(q.code));
  q.nonce = shareMyNonce;

  unsigned long t0 = millis();
  while (!shareGotCreds && millis() - t0 < SHARE_ASK_MS)
  {
    for (uint8_t ch = 1; ch <= 13 && !shareGotCreds; ch++)
    {
      esp_wifi_set_promiscuous(true);
      esp_wifi_set_channel(ch, WIFI_SECOND_CHAN_NONE);
      esp_wifi_set_promiscuous(false);
      esp_now_send(SHARE_BCAST, (const uint8_t *)&q, sizeof(q));
      unsigned long w = millis();
      while (!shareGotCreds && millis() - w < SHARE_CH_WAIT_MS)
        delay(5);
      wdtFeed();
    }
    Serial.print(".");
  }
  Serial.println();
  esp_now_del_peer(SHARE_BCAST);
  esp_now_deinit();

  if (!shareGotCreds)
  {
    Serial.println("[SHARE] No DOTS device answered");
    WiFi.persistent(true);
    return false;
  }
  Serial.printf("[SHARE] Got Wi-Fi '%s' from a nearby DOTS device - joining", shareSsid);
  WiFi.persistent(true); // save it, like the setup page does
  WiFi.begin(shareSsid, sharePass);
  memset(sharePass, 0, sizeof(sharePass));
  bool ok = waitForWiFi(WIFI_TRY_MS);
  if (!ok)
  {
    Serial.println("[SHARE] Couldn't join it");
    WiFi.disconnect();
  }
  return ok;
#else
  return false;
#endif
}

// NEXT + BACK held together for 3 s at power-on → open the setup page
bool setupButtonsHeld()
{
  unsigned long t0 = millis();
  while (millis() - t0 < 3000)
  {
    if (!(isDown(btnNext) && isDown(btnBack)))
      return false;
    delay(20);
  }
  return true;
}

void connectWiFi(bool openSetup)
{
  WiFi.mode(WIFI_STA);
  WiFi.setTxPower(WIFI_POWER_8_5dBm); // smaller current spikes → fewer brownouts
  WiFi.setAutoReconnect(true);

  WiFiManager wm;
  wm.setDebugOutput(false);
  wm.setConfigPortalTimeout(PORTAL_TIMEOUT_S);
  wm.setConnectTimeout(20);
  wm.setTitle("Braille D.O.T.S. Wi-Fi setup");
  char apName[32];
  snprintf(apName, sizeof(apName), "%s-SETUP", DEVICE_CODE);

  while (true)
  {
    if (!openSetup)
    {
      if (wm.getWiFiIsSaved())
      {
        Serial.printf("[WiFi] Connecting to saved network '%s'", wm.getWiFiSSID().c_str());
        WiFi.begin();
        if (waitForWiFi(WIFI_TRY_MS))
          break;
        WiFi.disconnect();
      }
#ifdef WIFI_SSID
      if (tryNetwork(WIFI_SSID, WIFI_PASS))
        break;
#endif
#ifdef BACKUP_SSID
      if (tryNetwork(BACKUP_SSID, BACKUP_PASS))
        break;
#endif
      if (askNeighbours()) // v7.6: a nearby DOTS device shares its Wi-Fi
        break;
    }
    openSetup = false;

    allCoilsOff();
    Serial.printf("\n[WiFi] SETUP PAGE OPEN — on a phone, join Wi-Fi '%s' (password: %s),\n"
                  "       then pick the classroom network. Closes after %d min.\n",
                  apName, SETUP_AP_PASS, PORTAL_TIMEOUT_S / 60);
    PLAY(SND_SETUP);
    WiFi.persistent(true);
    bool wdtWasOn = loopWdtOn;
    loopWdtPause(); // the setup page waits up to 5 min
    bool portalOk = wm.startConfigPortal(apName, SETUP_AP_PASS);
    if (wdtWasOn)
      loopWdtStart();
    if (portalOk)
      break; // connected and saved
    Serial.println("[WiFi] Setup page timed out — trying the known networks again");
  }
  Serial.printf("[WiFi] Connected to '%s'! IP: %s\n", WiFi.SSID().c_str(),
                WiFi.localIP().toString().c_str());
  shareBegin(); // v7.6: now this device can give its Wi-Fi to others
}

// ═════════════════════════════════════════════════════════════
// SETUP
// ═════════════════════════════════════════════════════════════

void setup()
{
  // Coils under control before ANYTHING else (the shift registers wake up
  // with random values). A 10k pull-up on /OE covers the moment before this.
  pinMode(PIN_OE, OUTPUT);
  digitalWrite(PIN_OE, HIGH); // outputs disabled
  pinMode(PIN_DATA, OUTPUT);
  pinMode(PIN_CLOCK, OUTPUT);
  pinMode(PIN_LATCH, OUTPUT);
  allCoilsOff();

  Serial.begin(115200);
  delay(500);
  Serial.println("\n=== BRAILLE D.O.T.S. " FW_VERSION " (voice + sound) — Supabase Realtime ===");
  Serial.printf("[BOOT] Firmware %s for %s\n", FW_VERSION, DEVICE_CODE);
  {
    esp_reset_reason_t why = esp_reset_reason();
    const char *txt = why == ESP_RST_POWERON  ? "power on"
                      : why == ESP_RST_SW       ? "restarted by the firmware"
                      : why == ESP_RST_PANIC    ? "CRASH (see the backtrace above, if the monitor was open)"
                      : why == ESP_RST_TASK_WDT ? "WATCHDOG: the loop was stuck for 30 s"
                      : why == ESP_RST_INT_WDT  ? "WATCHDOG (interrupt)"
                      : why == ESP_RST_BROWNOUT ? "BROWNOUT: the power dipped (check the supply / USB)"
                      : why == ESP_RST_EXT      ? "reset button"
                                                : "other";
    Serial.printf("[BOOT] Last restart: %s (code %d)\n", txt, (int)why);
  }

  pinMode(PIN_LED, OUTPUT);
  buttonInit(btnNext);
  buttonInit(btnBack);
  buttonInit(btnAnswer);
  attachInterrupt(digitalPinToInterrupt(BTN_ANSWER), onAnswerIrq, ANSWER_TO_GND ? FALLING : RISING);

  allCoilsOff();
  delay(200);

  micInit(); // before WiFi, while RAM is still in one big piece
  spkInit();

#if SPK_TEST_ON_BOOT
  // Loud, long, steady tone so it's easy to hear and to measure
  Serial.println("[SPK] TEST: 1 kHz tone for 2 seconds...");
  {
    const Note test[] = {{1000, 2000, SINE, false}};
    playMelody(test, 1);
  }
  Serial.println("[SPK] TEST: done");
#endif

  // ── Wi-Fi (opens the setup page if nothing works) ──────────
  bool wantSetup = setupButtonsHeld();
  if (wantSetup)
    Serial.println("[WiFi] NEXT + BACK held → opening the Wi-Fi setup page");
  connectWiFi(wantSetup);
  clockStart(); // v8.0: NTP in the background (no waiting)

  // ── Register device (get UUID, set status = connected) ─────
  Serial.printf("\n[DEV] Pairing code: %s\n", DEVICE_CODE);
  int regFails = 0;
  while (!registerDevice())
  {
    Serial.println("[REG] Failed — retrying in 5s");
    if (++regFails >= REG_FAILS_TO_SETUP)
    {
      // Wi-Fi works but Supabase can't be reached (no internet on this network?)
      Serial.println("[REG] Can't reach the server from this Wi-Fi — opening the setup page");
      connectWiFi(true);
      regFails = 0;
    }
    delay(5000);
  }
  Serial.printf("[DEV] Registered. UUID: %s\n", deviceId);

  // ── Supabase Realtime ──────────────────────────────────────
  wsClient.beginSSL(SUPABASE_HOST, REALTIME_PORT, REALTIME_PATH);
  wsClient.onEvent(onWsEvent);
  wsClient.setExtraHeaders(
      ("apikey: " + String(SUPABASE_KEY) + "\r\n"
                                           "Authorization: Bearer " +
       String(SUPABASE_KEY))
          .c_str());
  wsClient.setReconnectInterval(1000); // quick return after an answer upload

  Serial.printf("[DEV] Pair in app with code: %s\n", DEVICE_CODE);
  Serial.printf("[PIN] At boot: NEXT=%s BACK=%s ANSWER=%s (should all be released)\n",
                isDown(btnNext) ? "PRESSED" : "released",
                isDown(btnBack) ? "PRESSED" : "released",
                isDown(btnAnswer) ? "PRESSED" : "released");
  Serial.printf("[MEM] free %u, largest block %u (end of setup)\n",
                (unsigned)ESP.getFreeHeap(), (unsigned)ESP.getMaxAllocHeap());
  Serial.println("[CMD] Waiting for commands...\n");
  loopWdtStart();
}

// ═════════════════════════════════════════════════════════════
// LOOP
// ═════════════════════════════════════════════════════════════

// ── NEXT / BACK: page through the stored word, 5 letters at a time ──
// Ported from v7.1b, with the v7.4 safety rules:
//   - does NOT restart the 60 s safety timer (the word's 60 s keep counting)
//   - refused while the heat budget is cooling down
//   - at most one page change per PAGE_MIN_MS (button mashing)
bool showPart(int idx)
{
  partIdx = idx;
  chunkLen = 0;
  for (int i = idx * 5; i < wordLen && chunkLen < 5; i++)
    chunkBuf[chunkLen++] = wordBuf[i];
  chunkBuf[chunkLen] = '\0';
  if (!chunkHasHeatRoom())
    return false; // too hot: display cleared, cooling down
  showChunk(); // punch counts in the heat budget like any other raise
  return true;
}

void pageWord(int dir) // +1 = NEXT, -1 = BACK
{
  unsigned long now = millis();
  if (now - lastPageAt < PAGE_MIN_MS)
    return; // too fast: ignore quietly
  lastPageAt = now;

  if (cooling)
  {
    Serial.println("[BTN] Cooling down - paging refused");
    PLAY(SND_ERROR);
    return;
  }
  if (wordLen == 0 || chunkLen == 0 || !energized)
  {
    Serial.println("[BTN] No word on the display");
    PLAY(SND_ERROR);
    return;
  }
  int target = partIdx + dir;
  if (target < 0 || target >= partCount)
  {
    COUNT(edge);    // v8.0
    PLAY(SND_EDGE); // already at the first / last part
    // Re-raise (handy if a pin dropped), but not when NEXT/BACK is being
    // mashed: every re-raise is another full-power punch on all its dots.
    if (millis() - stateTimer >= 2000)
    {
      Serial.printf("[WORD] %s part - showing part %d/%d again\n",
                    dir > 0 ? "Last" : "First", partIdx + 1, partCount);
      showPart(partIdx);
    }
    return; // nothing changed: don't message the app
  }

  Serial.printf("[WORD] Part %d/%d: '%.5s'\n", target + 1, partCount, wordBuf + target * 5);
  PLAY(SND_PAGE);
  if (!showPart(target))
    return;
  COUNT(page); // v8.0: a real part change
  // Only a real page change goes to the app log. A message for every press
  // (even ignored ones) flooded Realtime, which dropped the connection and
  // froze the buttons for a few seconds while the ESP32 reconnected.
  publishEvent(dir > 0 ? "chunk_end" : "chunk_start", partIdx, chunkLen);
  // No trackPresence() here: the app treats a presence update as a rejoin
  // and would re-send part 1. The 3 s "alive" signal already says what's showing.
}

void loop()
{
  unsigned long loopStart = millis();
  wdtFeed();
  wsClient.loop(); // can block for seconds while (re)connecting
  unsigned long now = millis();

  // v7.5: was an ANSWER press caught by the interrupt during a busy stretch?
  // (Only then does a quick tap get the "hold it" beep: a lone spike from
  // the coils switching, with the loop running normally, is ignored.)
  {
    unsigned long irq = ansIrqAt;
    if (irq && !ansIrqBusy && lastLoopAt && (long)(irq - lastLoopAt) >= 0 && now - lastLoopAt >= 150)
      ansIrqBusy = true;
  }
  lastLoopAt = loopStart;

  // ── Wi-Fi watchdog: lost for 2 min → restart (clean reconnect / setup) ──
  static unsigned long wifiLostAt = 0;
  if (WiFi.status() != WL_CONNECTED)
  {
    if (!wifiLostAt)
    {
      wifiLostAt = now;
      Serial.println("[WiFi] Lost — reconnecting...");
    }
    else if (now - wifiLostAt >= WIFI_LOST_RESTART_MS)
    {
      Serial.println("[WiFi] Still lost after 2 min — restarting");
      clearDisplay();
      delay(100);
      ESP.restart();
    }
  }
  else if (wifiLostAt)
  {
    Serial.println("[WiFi] Back");
    wifiLostAt = 0;
  }

  // ── "Alive" signal for the app ────────────────────────────
  if (presenceReady && now - lastAlive >= ALIVE_MS)
  {
    sendAlive();
    lastAlive = now;
  }

  // ── Heartbeat (v7.5: an unanswered one means a dead link) ─
  if (wsConnected && now - lastHeartbeat >= HEARTBEAT_MS)
  {
    sendHeartbeat();
    hbAwaiting = true;
    hbSentAt = now;
    lastHeartbeat = now;
  }
  if (wsConnected && hbAwaiting && now - hbSentAt >= HB_REPLY_MS)
  {
    Serial.println("[RT] No reply to the heartbeat - reconnecting");
    hbAwaiting = false;
    rtForceReconnect = true;
  }

  // ── Commands channel: joined and confirmed? (v7.5) ────────
  if (wsConnected && !cmdReady && !cmdRejoinAt && cmdJoinSentAt &&
      now - cmdJoinSentAt >= CMD_JOIN_TIMEOUT_MS)
    scheduleCmdRejoin("no reply to the join");
  if (wsConnected && cmdRejoinAt && (long)(now - cmdRejoinAt) >= 0)
  {
    cmdRejoinAt = 0;
    Serial.println("[RT] Joining the commands channel again");
    joinCommandsChannel();
  }
  if (rtForceReconnect)
  {
    rtForceReconnect = false;
    wsClient.disconnect(); // real drop: the display clears, it reconnects by itself
  }

  // ── Realtime unreachable for 60 s → restart while idle (v7.5) ─
  if (!wsConnected && !rtPaused && WiFi.status() == WL_CONNECTED)
  {
    if (!rtDownSince)
      rtDownSince = now;
    else if (now - rtDownSince >= RT_DOWN_RESTART_MS && chunkLen == 0 && !energized)
    {
      Serial.printf("[RT] Can't reach Realtime for %lu s (largest block %u) - restarting\n",
                    (now - rtDownSince) / 1000, (unsigned)ESP.getMaxAllocHeap());
      delay(100);
      ESP.restart();
    }
  }
  else
    rtDownSince = 0;

  // ── Memory (v7.5) ──────────────────────────────────────────
  static unsigned long lastMemLog = 0;
  if (now - lastMemLog >= MEM_LOG_MS)
  {
    lastMemLog = now;
    uint32_t big = ESP.getMaxAllocHeap();
    Serial.printf("[MEM] free %u, largest block %u%s\n", (unsigned)ESP.getFreeHeap(), (unsigned)big,
                  big < MIN_TLS_HEAP ? "  <-- too low for secure connections" : "");
    if (big < MIN_TLS_HEAP && chunkLen == 0 && !energized && !wsConnected)
    {
      Serial.println("[MEM] Memory too fragmented to reconnect - restarting while idle");
      delay(100);
      ESP.restart();
    }
  }

  // ── Buttons (debounced, one action per press) ─────────────
  // NEXT / BACK page through the word on the device (app only logs it)
  if (buttonPressed(btnNext))
  {
    Serial.println("[BTN] NEXT");
    COUNT(next); // v8.0: every press, also ones the 300 ms limit ignores
    pageWord(+1);
  }
  if (buttonPressed(btnBack))
  {
    Serial.println("[BTN] BACK");
    COUNT(back); // v8.0
    pageWord(-1);
  }
  const unsigned long irqPressAt = ansIrqAt; // v8.0: the press edge, for T1
  bool answerNow = buttonPressed(btnAnswer);
  if (!answerNow && ansIrqAt && millis() - ansIrqAt >= BTN_STABLE_MS)
  { // v7.5: the interrupt saw a press that the loop missed while busy
    if (isDown(btnAnswer))
    {
      Serial.println("[BTN] ANSWER (caught while busy)");
      btnAnswer.stable = btnAnswer.raw = digitalRead(btnAnswer.pin);
      answerNow = true;
    }
    else if (ansIrqBusy && millis() - ansIrqAt < 3000)
    {
      Serial.println("[BTN] ANSWER tapped while busy - hold it while speaking");
      PLAY(SND_HOLD);
      COUNT(taps); // v8.0
    }
    ansIrqAt = 0;
    ansIrqBusy = false;
  }
  if (answerNow)
  {
    Serial.println("[BTN] ANSWER");
    // v8.0: T1 = the interrupt's press edge if it's recent, else the
    // debounced press (which is BTN_STABLE_MS after the edge)
    const unsigned long nowMs = millis();
    const unsigned long pressMs = (irqPressAt && nowMs - irqPressAt < 5000) ? irqPressAt : nowMs - BTN_STABLE_MS;
    ansIrqAt = 0;
    ansIrqBusy = false;
    handleAnswerButton(pressMs);
  }

  // ── v8.0: a latency test answer from the admin ────────────
  if (ptest.active)
    runLatencyTest();

  // ── Wi-Fi sharing: answer a nearby device asking (v7.6) ───
  shareTick();

  // ── v8.0: telemetry when idle (never with dots up) ────────
  idleTelemetryTick(millis());

  // ── Punch → hold, heat budget, 60 s timer ─────────────────
  coilSafetyTick();
}