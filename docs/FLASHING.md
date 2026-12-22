# Flashing a DOTS device

There are two ways to put firmware on a Braille D.O.T.S. device:

- **With PlatformIO** (developers): `cd firmware`, then `pio run -e dots1 -t upload` for DOTS-0001 (`dots2`, `dots3` for the others). See the main [README](../README.md#build-and-flash).
- **From the browser** (no PlatformIO on the flashing computer): build the `.bin` files once, then flash them with Chrome or Edge. This guide covers that way.

> [!WARNING]
> **Each device has its own files. Never flash one device's file onto another device.**
> The device code is built into the file. A DOTS-0001 file on the DOTS-0002 box would make it call itself DOTS-0001, and the two devices would get each other's words and answers. Check the device code in the file name against the device before every flash (step 2).

> [!IMPORTANT]
> The `.bin` files contain the Wi-Fi name and password from `firmware/include/secrets.h`. Share them only privately, never in a group chat or a public folder, and delete them when you're done. They are never committed to git (`firmware/builds/` is gitignored) and are not part of the handover copy.

## Making the files

The repository has no `.bin` files. Make them on a computer with PlatformIO, from `firmware/`, after creating `include/secrets.h` from `include/secrets.h.example`:

```bash
pio run -e dots1
python make_flash_files.py --build .pio/build/dots1 --device DOTS-0001 --version v8.0
```

Use PlatformIO's own Python for the script (it needs `pyserial`, which PlatformIO already has; on Windows: `%USERPROFILE%\.platformio\penv\Scripts\python.exe`). Repeat for `dots2` / `DOTS-0002` and `dots3` / `DOTS-0003`. The files go to `firmware/builds/`, and their SHA-256 hashes are added to `firmware/builds/SHA256SUMS.txt`.

There are two files per device and version. The offset is in the file name.

| File | Flash at | When to use it |
|---|---|---|
| `DOTS-000X_v8.0_FULL_at_0x0.bin` | **0x0** | The **first** flash of a board, and to repair a device that won't start. **Erases the saved Wi-Fi** (see "After a FULL flash"). |
| `DOTS-000X_v8.0_UPDATE_at_0x10000.bin` | **0x10000** | Later updates of the same firmware line. **Keeps the saved Wi-Fi.** |

`X` is 1, 2 or 3. A FULL file always goes at **0x0**; an UPDATE file always goes at **0x10000**. Wrong offset = the device won't start; nothing is damaged, just flash again with the right offset.

To go back to an older version, check out its tag (for example `git checkout v7.9`), make its files the same way, and flash its UPDATE file (or its FULL file if the device doesn't start). Older firmware works with the current server: v7.9 grades as before, it just sends no timing data.

When you change the firmware, roll it out on **one device first** and keep the others on the old version until it passes a bench test. [archive/firmware-v8-bench-test.md](archive/firmware-v8-bench-test.md) is the one used for v8.0 and is a good model.

## What you need

- Chrome or Edge on a Windows, Mac or Linux computer (not a phone, not Firefox or Safari).
- A USB data cable (some cables only charge; if the port never shows up, try another cable).
- If Windows doesn't show a port: the USB driver for the board's USB chip, **CP210x** (Silicon Labs) or **CH340** (WCH), from the chip maker's website.
- The browser flasher: **Espressif's ESP Tool** at <https://espressif.github.io/esptool-js/>

## Steps

1. **Switch off the solenoid power supply** if it is separate from USB. Coils are switched off at start-up anyway; this is just a precaution.
2. **Check which device this is.** Plug the device in by USB. In ESP Tool, open the **Console** section, pick the port, set **115200** baud, and start it. Press the device's **EN** (reset) button. Find this line:

   ```
   [DEV] Pairing code: DOTS-0001
   ```

   That code must match the file you are about to flash. Stop the console (the port can only be used by one thing at a time).
3. **Connect for flashing.** In the **Program** section, pick a baud rate (**921600**; if it fails, use **115200**), click **Connect** and pick the port. If it says it can't connect, hold the board's **BOOT** button, click Connect again, and let go when it starts.
4. **Choose the file and offset.** Set **Flash Address** to the offset in the file name (`0x0` for FULL, `0x10000` for UPDATE) and choose the file. One file only.
5. **Don't click Erase Flash.** It isn't needed, and it would also erase the saved Wi-Fi and the stored test clips.
6. **Click Program** and wait for 100%. It takes about 30–60 seconds.
7. **Check the version.** Disconnect in the Program section, open the **Console** again at **115200**, and press **EN**. You should see (with this device's code):

   ```
   === BRAILLE D.O.T.S. v8.0 (voice + sound) — Supabase Realtime ===
   [BOOT] Firmware v8.0 for DOTS-0001
   ...
   [DEV] Pairing code: DOTS-0001
   ```

   Firmware older than v8.0 has no `[BOOT] Firmware` line.
8. Switch the solenoid power back on.

## After a FULL flash: the Wi-Fi

A FULL file erases the saved Wi-Fi. The device then finds a network by itself, in this order:

1. The Wi-Fi from `secrets.h` built into the firmware (`WIFI_SSID`, then `BACKUP_SSID` if set).
2. **Another DOTS device nearby.** Keep a second device **switched on, connected and within a few metres** while the flashed one starts. It hands over its Wi-Fi over ESP-NOW, encrypted with `SHARE_KEY` (both devices must be built with the same one). The flashed device plays a short two-tone "asking" sound and the console shows `[SHARE] Got Wi-Fi ... from a nearby DOTS device`.
3. If neither works within about a minute, it opens its own Wi-Fi hotspot, **`DOTS-000X-SETUP`** (password `SETUP_AP_PASS` in `main.cpp`). Join it with a phone, pick the classroom Wi-Fi, and type its password. The page closes after 5 minutes and tries again. Holding NEXT + BACK for 3 s while powering on opens the setup page directly.

An UPDATE file keeps the saved Wi-Fi, so none of this happens.

## Useful console lines after flashing

- the `[BOOT] Firmware ...` line (version and device code);
- `[BOOT] Last restart: ...` (why the last restart happened: `WATCHDOG`, `CRASH` or `BROWNOUT` need a look);
- the `[MEM] free ..., largest block ...` lines (the one marked `end of setup`, and a few of the ones that come every minute);
- every `[CLK] ...` line (the clock sync results).
