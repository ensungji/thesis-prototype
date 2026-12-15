// mobile/lib/wav.ts
// Checks a WAV file for Latency Test Mode (admin → Latency → Clips) before it
// is uploaded to the latency-clips bucket. Same rule as the firmware's
// clipParse (firmware v8.0): RIFF/WAVE, a "fmt " chunk with PCM (1), mono,
// 16 000 Hz, 16-bit, then a "data" chunk of 0.1 s to 5 s. Other chunks
// (LIST, fact, …) are skipped. The bucket also caps a file at 512 KiB.
//
// Pure: no imports, so node --test can run it.

export const CLIP_SAMPLE_RATE = 16000;
export const CLIP_MIN_MS = 100;
export const CLIP_MAX_MS = 5000;
export const CLIP_MAX_FILE_BYTES = 524288; // bucket file_size_limit (migration 32)

const BYTES_PER_MS = (CLIP_SAMPLE_RATE * 2) / 1000; // mono, 16-bit

export type WavInfo = {
  format: number; // 1 = PCM
  channels: number;
  sampleRate: number;
  bits: number;
  dataBytes: number;
  durationMs: number;
};

export type WavCheck = { ok: true; info: WavInfo } | { ok: false; error: string; info?: WavInfo };

const tag = (b: Uint8Array, at: number) => String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3]);
const u16 = (b: Uint8Array, at: number) => b[at] | (b[at + 1] << 8);
const u32 = (b: Uint8Array, at: number) => (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)) >>> 0;

/** Reads the header. null when it isn't a RIFF/WAVE file with fmt + data chunks. */
export function readWav(bytes: Uint8Array): WavInfo | null {
  if (bytes.length < 12 || tag(bytes, 0) !== "RIFF" || tag(bytes, 8) !== "WAVE") return null;
  let fmt: Omit<WavInfo, "dataBytes" | "durationMs"> | null = null;
  let pos = 12;
  while (pos + 8 <= bytes.length) {
    const id = tag(bytes, pos);
    const len = u32(bytes, pos + 4);
    pos += 8;
    if (id === "fmt ") {
      if (len < 16 || pos + 16 > bytes.length) return null;
      fmt = { format: u16(bytes, pos), channels: u16(bytes, pos + 2), sampleRate: u32(bytes, pos + 4), bits: u16(bytes, pos + 14) };
    } else if (id === "data") {
      if (!fmt) return null;
      // A data length past the end of the file (some recorders write 0 or
      // 0xFFFFFFFF while streaming): use what is really there, as the device does
      let dataBytes = Math.min(len, bytes.length - pos);
      dataBytes -= dataBytes % 2;
      const bytesPerMs = (fmt.sampleRate * fmt.channels * (fmt.bits / 8)) / 1000;
      return { ...fmt, dataBytes, durationMs: bytesPerMs > 0 ? Math.round(dataBytes / bytesPerMs) : 0 };
    }
    pos += len + (len & 1);
  }
  return null;
}

/** Is it a clip the device will accept? The error says what to change. */
export function checkClip(bytes: Uint8Array): WavCheck {
  if (bytes.length > CLIP_MAX_FILE_BYTES) {
    return { ok: false, error: `The file is ${Math.round(bytes.length / 1024)} KB; the limit is 512 KB.` };
  }
  const info = readWav(bytes);
  if (!info) return { ok: false, error: "This isn't a WAV file (RIFF/WAVE with fmt and data parts)." };
  const wrong: string[] = [];
  if (info.format !== 1) wrong.push(`format ${info.format} (needs PCM)`);
  if (info.channels !== 1) wrong.push(`${info.channels} channels (needs mono)`);
  if (info.sampleRate !== CLIP_SAMPLE_RATE) wrong.push(`${info.sampleRate} Hz (needs 16000 Hz)`);
  if (info.bits !== 16) wrong.push(`${info.bits}-bit (needs 16-bit)`);
  if (wrong.length) return { ok: false, error: `The clip is ${wrong.join(", ")}.`, info };
  const ms = info.dataBytes / BYTES_PER_MS;
  if (ms < CLIP_MIN_MS) return { ok: false, error: "The clip is shorter than 0.1 s.", info };
  if (ms > CLIP_MAX_MS) return { ok: false, error: `The clip is ${(ms / 1000).toFixed(1)} s; the limit is 5 s.`, info };
  return { ok: true, info };
}
