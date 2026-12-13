// Unit tests for lib/wav.ts (latency clip check, same rule as the firmware).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readWav, checkClip, CLIP_MAX_FILE_BYTES } from "../lib/wav.ts";

// A WAV file: header fields + `dataBytes` of silence; extra chunks before data
function wav({ format = 1, channels = 1, rate = 16000, bits = 16, dataBytes = 32000, extra = [], dataLen } = {}) {
  const chunks = [];
  const fmt = new Uint8Array(24);
  const fv = new DataView(fmt.buffer);
  fmt.set([0x66, 0x6d, 0x74, 0x20]); // "fmt "
  fv.setUint32(4, 16, true);
  fv.setUint16(8, format, true);
  fv.setUint16(10, channels, true);
  fv.setUint32(12, rate, true);
  fv.setUint32(16, (rate * channels * bits) / 8, true);
  fv.setUint16(20, (channels * bits) / 8, true);
  fv.setUint16(22, bits, true);
  chunks.push(fmt);
  for (const e of extra) chunks.push(e);
  const data = new Uint8Array(8 + dataBytes);
  data.set([0x64, 0x61, 0x74, 0x61]); // "data"
  new DataView(data.buffer).setUint32(4, dataLen ?? dataBytes, true);
  chunks.push(data);
  const body = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(12 + body);
  out.set([0x52, 0x49, 0x46, 0x46]); // RIFF
  new DataView(out.buffer).setUint32(4, 4 + body, true);
  out.set([0x57, 0x41, 0x56, 0x45], 8); // WAVE
  let at = 12;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

function listChunk(len) {
  const c = new Uint8Array(8 + len + (len & 1));
  c.set([0x4c, 0x49, 0x53, 0x54]); // "LIST"
  new DataView(c.buffer).setUint32(4, len, true);
  return c;
}

test("a 1 s, 16 kHz mono 16-bit PCM clip passes", () => {
  const r = checkClip(wav());
  assert.equal(r.ok, true);
  assert.deepEqual(r.info, { format: 1, channels: 1, sampleRate: 16000, bits: 16, dataBytes: 32000, durationMs: 1000 });
});

test("other chunks before data (odd length, padded) are skipped", () => {
  const r = checkClip(wav({ extra: [listChunk(5)] }));
  assert.equal(r.ok, true);
  assert.equal(r.info.durationMs, 1000);
});

test("exactly 5 s passes; 5.1 s fails; under 0.1 s fails", () => {
  assert.equal(checkClip(wav({ dataBytes: 160000 })).ok, true);
  const long = checkClip(wav({ dataBytes: 163200 }));
  assert.equal(long.ok, false);
  assert.match(long.error, /5\.1 s; the limit is 5 s/);
  assert.match(checkClip(wav({ dataBytes: 3000 })).error, /shorter than 0\.1 s/);
  assert.equal(checkClip(wav({ dataBytes: 3200 })).ok, true);
});

test("stereo, 44.1 kHz, 8-bit and non-PCM are refused, each named", () => {
  const r = checkClip(wav({ channels: 2, rate: 44100, bits: 8, format: 3 }));
  assert.equal(r.ok, false);
  assert.match(r.error, /format 3 \(needs PCM\)/);
  assert.match(r.error, /2 channels \(needs mono\)/);
  assert.match(r.error, /44100 Hz \(needs 16000 Hz\)/);
  assert.match(r.error, /8-bit \(needs 16-bit\)/);
});

test("a data length past the end of the file uses what is there (as the device does)", () => {
  const r = readWav(wav({ dataBytes: 16000, dataLen: 0xffffffff }));
  assert.equal(r.dataBytes, 16000);
  assert.equal(r.durationMs, 500);
});

test("not a WAV, or data before fmt: refused", () => {
  assert.equal(readWav(new Uint8Array([1, 2, 3])), null);
  assert.equal(checkClip(new TextEncoder().encode("ID3 not a wave file at all")).ok, false);
  const noFmt = new Uint8Array(20 + 8);
  noFmt.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45, 0x64, 0x61, 0x74, 0x61, 8, 0, 0, 0]);
  assert.equal(readWav(noFmt), null);
});

test("a file over 512 KB is refused before parsing", () => {
  const r = checkClip(new Uint8Array(CLIP_MAX_FILE_BYTES + 1));
  assert.equal(r.ok, false);
  assert.match(r.error, /limit is 512 KB/);
});
