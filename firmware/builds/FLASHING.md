# Flashing a DOTS device from the browser

This guide is for flashing firmware **v8.0** onto a Braille D.O.T.S. device, or putting **v7.9** back, without PlatformIO. You only need a computer with Chrome or Edge and a USB cable.

> [!WARNING]
> **Each device has its own files. Never flash one device's file onto another device.**
> The device code is built into the file. A DOTS-0001 file on the DOTS-0002 box would make it call itself DOTS-0001, and the two devices would get each other's words and answers. Check the device code in the file name against the device before every flash (step 2).

> [!IMPORTANT]
> These `.bin` files contain the classroom Wi-Fi password. Share them only privately, never in a group chat or a public folder, and delete them when you're done. They are never committed to git.

## The files

There are two files per device and version. The offset is in the file name.

| File | Flash at | When to use it |
|---|---|---|
| `DOTS-000X_v8.0_FULL_at_0x0.bin` | **0x0** | The **first** v8.0 flash, and to repair a device that won't start. **Erases the saved Wi-Fi** (see "After a FULL flash"). |
| `DOTS-000X_v8.0_UPDATE_at_0x10000.bin` | **0x10000** | Later v8.0 updates. **Keeps the saved Wi-Fi.** |
| `DOTS-000X_v7.9_FULL_at_0x0.bin` | **0x0** | Rollback to v7.9, if the UPDATE file doesn't work. Erases the saved Wi-Fi. |
| `DOTS-000X_v7.9_UPDATE_at_0x10000.bin` | **0x10000** | Rollback to v7.9. Keeps the saved Wi-Fi. |

`X` is 1, 2 or 3. A FULL file always goes at **0x0**; an UPDATE file always goes at **0x10000**. Wrong offset = the device won't start; nothing is damaged, just flash again with the right offset.

Roll out **one device first**. Keep the second device on v7.9 until the first one passes the bench test (`docs/firmware-v8-bench-test.md`).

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

   For a rollback, the first line says **v7.9** and there is no `[BOOT] Firmware` line.
8. Switch the solenoid power back on.

## After a FULL flash: the Wi-Fi

A FULL file erases the saved Wi-Fi. The device then finds a network by itself, in this order:

1. The Wi-Fi built into the firmware (if it's the classroom network, it just connects).
2. **Another DOTS device nearby.** Keep the second device **switched on, connected and within a few metres** while the flashed one starts. It hands over its Wi-Fi over ESP-NOW. The flashed device plays a short two-tone "asking" sound and the console shows `[SHARE] Got Wi-Fi ... from a nearby DOTS device`.
3. If neither works within about a minute, it opens its own Wi-Fi hotspot, **`DOTS-000X-SETUP`** (password `dots1234`). Join it with a phone, pick the classroom Wi-Fi, and type its password. The page closes after 5 minutes and tries again.

An UPDATE file keeps the saved Wi-Fi, so none of this happens.

## Rolling back to v7.9

Flash the same device's **v7.9 UPDATE** file at **0x10000**, as in the steps above. It keeps the Wi-Fi. If the device still doesn't start, flash its **v7.9 FULL** file at **0x0** and follow "After a FULL flash".

Rolling back changes nothing on the server: v7.9 grades exactly as before, it just sends no timing.

## What to copy back after flashing

Copy these console lines into the bench test notes:

- the `[BOOT] Firmware ...` line;
- the `[MEM] free ..., largest block ...` lines (the one marked `end of setup`, and a few of the ones that come every minute);
- every `[CLK] ...` line (the clock sync results).
