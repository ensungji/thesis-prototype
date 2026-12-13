// Unit tests for lib/word-list.ts (the activity "Paste a list" parser and its previews).
// Run: npm test   (node --test with type stripping, no extra packages)
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseWordList, previewList, describeDropped, PREVIEW_MAX } from "../lib/word-list.ts";

// 100 different A–Z words: AAB, AAC, … (three letters, in a known order)
function hundredWords() {
  const out = [];
  const A = "A".charCodeAt(0);
  for (let i = 0; out.length < 100; i++) {
    out.push(String.fromCharCode(A + Math.floor(i / 676), A + (Math.floor(i / 26) % 26), A + (i % 26)));
  }
  return out;
}

const WORDS = hundredWords();

for (const [name, sep] of [
  ["one per line", "\n"],
  ["one per line (Windows line ends)", "\r\n"],
  ["commas", ","],
  ["commas and spaces", ", "],
  ["spaces", " "],
]) {
  test(`100 pasted words, ${name}: all kept, in order`, () => {
    const text = WORDS.map((w) => w.toLowerCase()).join(sep);
    const { words, dropped } = parseWordList(text);
    assert.equal(words.length, 100);
    assert.deepEqual(words, WORDS); // uppercased, same order
    assert.deepEqual(dropped, []);
  });
}

test("a trailing new line or comma adds nothing", () => {
  assert.deepEqual(parseWordList("cat\ndog\n").words, ["CAT", "DOG"]);
  assert.deepEqual(parseWordList("cat, dog,").words, ["CAT", "DOG"]);
});

test("repeats and words already in the activity are dropped, the rest keep their order", () => {
  const { words, dropped } = parseWordList("sun cat moon cat dog", ["DOG"]);
  assert.deepEqual(words, ["SUN", "CAT", "MOON"]);
  assert.deepEqual(
    dropped.map((d) => d.text),
    ["cat", "dog"]
  );
});

test("previewList: short lists are named in full", () => {
  assert.equal(previewList(["CAT", "DOG"]), "CAT, DOG");
  assert.equal(previewList(WORDS.slice(0, PREVIEW_MAX)), WORDS.slice(0, PREVIEW_MAX).join(", "));
  assert.equal(previewList([]), "");
});

test("previewList: 100 words name the first 10, then 'and 90 more'", () => {
  const text = previewList(WORDS);
  assert.equal(text, `${WORDS.slice(0, 10).join(", ")} … and 90 more`);
});

test("describeDropped is shortened the same way", () => {
  const dropped = WORDS.map((w) => ({ text: w, reason: "already in the list" }));
  const text = describeDropped(dropped);
  assert.match(text, /^AAA \(already in the list\), /);
  assert.match(text, / … and 90 more$/);
  assert.equal(describeDropped([{ text: "don't", reason: "not A–Z letters only" }]), "don't (not A–Z letters only)");
});
