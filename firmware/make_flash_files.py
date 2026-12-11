"""Makes the two flash files for one device from a PlatformIO build.

    <code>_<version>_FULL_at_0x0.bin       bootloader + partitions + boot_app0 + app,
                                          flashed at 0x0 (first flash; erases the
                                          saved Wi-Fi, see builds/FLASHING.md)
    <code>_<version>_UPDATE_at_0x10000.bin  the app only, flashed at 0x10000
                                          (keeps the saved Wi-Fi)

Usage (PlatformIO's Python, from firmware/):
    python make_flash_files.py --build .pio/build/dots1 --device DOTS-0001 --version v8.0

The files contain the device's build settings (and the Wi-Fi in
include/secrets.h), so they go to builds/, which git ignores. Never commit them.
"""

import argparse
import hashlib
import os
import shutil
import subprocess
import sys

HOME = os.path.expanduser("~")
PKG = os.path.join(HOME, ".platformio", "packages")
ESPTOOL = os.path.join(PKG, "tool-esptoolpy", "esptool.py")
BOOT_APP0 = os.path.join(PKG, "framework-arduinoespressif32", "tools", "partitions", "boot_app0.bin")
# esp32dev as PlatformIO builds it (see the elf2image step of `pio run -v`)
FLASH = ["--flash_mode", "dio", "--flash_freq", "40m", "--flash_size", "4MB"]


def sha256(path):
    with open(path, "rb") as f:
        return hashlib.sha256(f.read()).hexdigest()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--build", required=True, help="e.g. .pio/build/dots1")
    ap.add_argument("--device", required=True, help="e.g. DOTS-0001")
    ap.add_argument("--version", required=True, help="e.g. v8.0")
    ap.add_argument("--out", default="builds")
    a = ap.parse_args()

    parts = {name: os.path.join(a.build, name) for name in ("bootloader.bin", "partitions.bin", "firmware.bin")}
    for p in list(parts.values()) + [BOOT_APP0, ESPTOOL]:
        if not os.path.isfile(p):
            sys.exit(f"missing: {p}")
    os.makedirs(a.out, exist_ok=True)

    full = os.path.join(a.out, f"{a.device}_{a.version}_FULL_at_0x0.bin")
    update = os.path.join(a.out, f"{a.device}_{a.version}_UPDATE_at_0x10000.bin")
    subprocess.run(
        [sys.executable, ESPTOOL, "--chip", "esp32", "merge_bin", "-o", full, *FLASH,
         "0x1000", parts["bootloader.bin"],
         "0x8000", parts["partitions.bin"],
         "0xe000", BOOT_APP0,
         "0x10000", parts["firmware.bin"]],
        check=True,
    )
    shutil.copyfile(parts["firmware.bin"], update)

    # the version and device must be inside the app, or the wrong build was used
    with open(update, "rb") as f:
        app = f.read()
    for needle in (a.version.encode(), a.device.encode()):
        if needle not in app:
            sys.exit(f"{update} doesn't contain {needle!r}: wrong build?")

    with open(os.path.join(a.out, "SHA256SUMS.txt"), "a", encoding="utf-8") as s:
        for p in (full, update):
            s.write(f"{sha256(p)}  {os.path.basename(p)}  ({os.path.getsize(p)} bytes)\n")
    print(f"{full}\n{update}")


if __name__ == "__main__":
    main()
