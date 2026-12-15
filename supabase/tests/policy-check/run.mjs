// Runs the stub schema, every migration in order, then behaviour checks.
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const migDir = process.argv[2];
const db = new PGlite();
let failures = 0;

const A = "aaaaaaaa-0000-0000-0000-000000000000";
const B = "bbbbbbbb-0000-0000-0000-000000000000";
const D = "dddddddd-0000-0000-0000-000000000000";

async function as(user, role, sql) {
  await db.exec("reset role");
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [user ?? ""]);
  if (role) await db.exec(`set role ${role}`);
  try {
    return await db.query(sql);
  } finally {
    await db.exec("reset role");
  }
}

async function check(name, fn) {
  try {
    const msg = await fn();
    console.log(`PASS  ${name}${msg ? "  (" + msg + ")" : ""}`);
  } catch (e) {
    failures++;
    console.log(`FAIL  ${name}: ${e.message}`);
  }
}
const expectError = async (p, re) => {
  try { await p; } catch (e) { if (!re || re.test(e.message)) return e.message; throw new Error("wrong error: " + e.message); }
  throw new Error("expected an error, got none");
};
const eq = (a, b, what) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`); };

await db.exec(readFileSync(new URL("./stub.sql", import.meta.url), "utf8"));

// ── migrations, in file order ────────────────────────────────────────────────
for (const f of readdirSync(migDir).filter((f) => f.endsWith(".sql")).sort()) {
  await check(`migration ${f}`, async () => { await db.exec(readFileSync(join(migDir, f), "utf8")); });
}
await check("LATER migration parses and runs (on the stub)", async () => {
  const f = readdirSync(migDir).find((f) => f.startsWith("LATER_"));
  await db.exec("begin");
  try {
    // stub lacks these policies; create them so the drops are real
    await db.exec(`create policy "esp32 insert devices" on devices for insert to anon with check (true);
                   create policy "esp32 update devices" on devices for update to anon using (true) with check (true);`);
    await db.exec(readFileSync(join(migDir, f), "utf8"));
  } finally { await db.exec("rollback"); }
});

// ── 01/02/03 profiles ────────────────────────────────────────────────────────
await check("teacher can't make themselves admin", () =>
  expectError(as(A, "authenticated", `update profiles set role = 'admin' where id = '${A}'`), /Only an admin/));
await check("teacher can't reactivate / change is_active", () =>
  expectError(as(A, "authenticated", `update profiles set is_active = false where id = '${A}'`), /Only an admin/));
await check("teacher can still edit their own name", async () => {
  const r = await as(A, "authenticated", `update profiles set full_name = 'Alice', active_device_id = 'x' where id = '${A}' returning id`);
  eq(r.rows.length, 1, "rows");
});
await check("admin can deactivate a teacher", async () => {
  const r = await as(D, "authenticated", `update profiles set is_active = false where id = '${B}' returning is_active`);
  eq(r.rows, [{ is_active: false }], "rows");
  await as(D, "authenticated", `update profiles set is_active = true where id = '${B}'`);
});
await check("SQL editor (no user) can promote by hand", async () => {
  await as(null, null, `update profiles set role = 'admin' where id = '${B}'`);
  await as(null, null, `update profiles set role = 'teacher' where id = '${B}'`);
});
await check("deactivated admin is not an admin", async () => {
  await as(null, null, `update profiles set is_active = false where id = '${D}'`);
  const r = await as(D, "authenticated", `select public.is_admin() as a, public.dots_is_admin() as b`);
  await as(null, null, `update profiles set is_active = true where id = '${D}'`);
  eq(r.rows, [{ a: false, b: false }], "is_admin");
});
await check("anon can no longer insert profiles", () =>
  expectError(as(null, "anon", `insert into profiles (id, role) values (gen_random_uuid(), 'admin')`), /row-level security/));
await check("sign-up with role=admin in metadata becomes a teacher", async () => {
  await as(null, null, `insert into auth.users values ('99999999-0000-0000-0000-000000000000', 'n@x', '{"role":"admin","full_name":"N"}')`);
  const r = await as(null, null, `select role, full_name from profiles where id = '99999999-0000-0000-0000-000000000000'`);
  eq(r.rows, [{ role: "teacher", full_name: "N" }], "profile");
});

// ── 04 dedupe ────────────────────────────────────────────────────────────────
await check("dedupe keeps the teacher's grade over newer voice answers (null graded_by ranks below it)", async () => {
  const r = await as(null, null, `select id from word_attempts where session_word_id = '11000000-0000-0000-0000-000000000000' and student_id is not null order by id`);
  eq(r.rows.map((x) => x.id), ["f1000000-0000-0000-0000-000000000000"], "kept");
  const l = await as(null, null, `select word_attempt_id from letter_attempts`);
  eq(l.rows, [{ word_attempt_id: "f1000000-0000-0000-0000-000000000000" }], "letter_attempts moved to kept row");
  const b = await as(null, null, `select count(*)::int as n from audit_backup.word_attempts_dupes_20261019`);
  eq(b.rows, [{ n: 2 }], "backup");
});
await check("dedupe leaves rows without a student alone", async () => {
  const r = await as(null, null, `select count(*)::int as n from word_attempts where student_id is null`);
  eq(r.rows, [{ n: 2 }], "student-less rows");
  await as(null, null, `delete from word_attempts where student_id is null`);
});
await check("second answer for the same word is now rejected (23505)", () =>
  expectError(as(null, null, `insert into word_attempts (student_id, session_word_id) values ('a1000000-0000-0000-0000-000000000000', '11000000-0000-0000-0000-000000000000')`), /duplicate key/));
await check("answers without a word id never clash", async () => {
  await as(null, null, `insert into word_attempts (student_id) values ('a2000000-0000-0000-0000-000000000000'), ('a2000000-0000-0000-0000-000000000000')`);
  await as(null, null, `delete from word_attempts where session_word_id is null`);
});

// ── 05 word_attempts policies + app hand-grade flow ──────────────────────────
await check("teacher can't regrade another class's answer", async () => {
  const r = await as(A, "authenticated", `update word_attempts set is_correct = false where id = 'f6000000-0000-0000-0000-000000000000' returning id`);
  eq(r.rows.length, 0, "rows updated");
});
await check("teacher can't insert an answer for another class's student", () =>
  expectError(as(A, "authenticated", `insert into word_attempts (student_id, graded_by) values ('b1000000-0000-0000-0000-000000000000', 'teacher')`), /row-level security/));
await check("hand grade: insert on conflict do nothing + update by pair", async () => {
  // DOG is a voice row: since migration 22 it can only be overridden once the session has ended
  await as(null, null, `update sessions set status = 'finished' where id = '5a000000-0000-0000-0000-000000000000'`);
  try { await handGradeDog(); } finally {
    await as(null, null, `update sessions set status = 'in_progress' where id = '5a000000-0000-0000-0000-000000000000'`);
  }
});
async function handGradeDog() {
  await as(A, "authenticated", `insert into word_attempts (id, student_id, session_word_id, is_correct, graded_by)
    values (gen_random_uuid(), 'a1000000-0000-0000-0000-000000000000', '12000000-0000-0000-0000-000000000000', true, 'teacher')
    on conflict (session_word_id, student_id) do nothing`);
  const r = await as(A, "authenticated", `update word_attempts set is_correct = true, needs_review = false, graded_by = 'teacher'
    where session_word_id = '12000000-0000-0000-0000-000000000000' and student_id = 'a1000000-0000-0000-0000-000000000000' returning id`);
  eq(r.rows.length, 1, "one row graded");
  // put DOG back to wrong for the stats test
  await as(null, null, `update word_attempts set is_correct = false, graded_by = 'auto' where id = 'f4000000-0000-0000-0000-000000000000'`);
}

// ── 06 storage ───────────────────────────────────────────────────────────────
await check("teacher reads only their own students' recordings", async () => {
  const r = await as(A, "authenticated", `select name from storage.objects`);
  eq(r.rows.map((x) => x.name), ["5a000000-0000-0000-0000-000000000000/a1000000-0000-0000-0000-000000000000/1_cat.wav"], "visible");
});

// ── 07/08 devices ────────────────────────────────────────────────────────────
await check("teacher sees own + free devices only", async () => {
  const r = await as(A, "authenticated", `select device_code from devices order by 1`);
  eq(r.rows.map((x) => x.device_code), ["DOTS-0001", "DOTS-0003"], "visible");
});
await check("pairing list: other class's device is taken, no student id", async () => {
  const r = await as(A, "authenticated", `select device_code, paired_student_id, taken from list_pairing_devices()`);
  eq(r.rows, [
    { device_code: "DOTS-0001", paired_student_id: "a1000000-0000-0000-0000-000000000000", taken: true },
    { device_code: "DOTS-0002", paired_student_id: null, taken: true },
    { device_code: "DOTS-0003", paired_student_id: null, taken: false },
  ], "list");
});
await check("claim a free device (releases the old one)", async () => {
  await as(A, "authenticated", `select claim_device('de300000-0000-0000-0000-000000000000', 'a1000000-0000-0000-0000-000000000000')`);
  const r = await as(null, null, `select device_code, paired_student_id from devices order by 1`);
  eq(r.rows.map((x) => [x.device_code, x.paired_student_id]), [
    ["DOTS-0001", null], ["DOTS-0002", "b1000000-0000-0000-0000-000000000000"], ["DOTS-0003", "a1000000-0000-0000-0000-000000000000"]], "devices");
});
await check("device with another of MY students moves to this one", async () => {
  // DOTS-0003 is with Ana now; give it to Ben
  await as(A, "authenticated", `select claim_device('de300000-0000-0000-0000-000000000000', 'a2000000-0000-0000-0000-000000000000')`);
  let r = await as(null, null, `select paired_student_id from devices where device_code = 'DOTS-0003'`);
  eq(r.rows, [{ paired_student_id: "a2000000-0000-0000-0000-000000000000" }], "moved to Ben");
  // and back to Ana (Ben then has none)
  await as(A, "authenticated", `select claim_device('de300000-0000-0000-0000-000000000000', 'a1000000-0000-0000-0000-000000000000')`);
  r = await as(null, null, `select paired_student_id from devices where device_code = 'DOTS-0003'`);
  eq(r.rows, [{ paired_student_id: "a1000000-0000-0000-0000-000000000000" }], "back to Ana");
});
await check("claim an unknown device fails", () =>
  expectError(as(A, "authenticated", `select claim_device('00000000-0000-0000-0000-000000000000', 'a1000000-0000-0000-0000-000000000000')`), /no such device/));
await check("claiming another class's device fails and changes nothing", async () => {
  await expectError(as(A, "authenticated", `select claim_device('de200000-0000-0000-0000-000000000000', 'a1000000-0000-0000-0000-000000000000')`), /already paired/);
  const r = await as(null, null, `select paired_student_id from devices where device_code = 'DOTS-0003'`);
  eq(r.rows, [{ paired_student_id: "a1000000-0000-0000-0000-000000000000" }], "old device still paired");
});
await check("claim for another class's student is refused", () =>
  expectError(as(A, "authenticated", `select claim_device('de100000-0000-0000-0000-000000000000', 'b1000000-0000-0000-0000-000000000000')`), /not your student/));
await check("direct unpair UPDATE no longer works", async () => {
  const r = await as(A, "authenticated", `update devices set paired_student_id = null where device_code = 'DOTS-0002' returning id`);
  eq(r.rows.length, 0, "rows");
});
await check("set_device_status: own device yes, other class's no", async () => {
  await as(A, "authenticated", `select set_device_status('de300000-0000-0000-0000-000000000000', 'connected')`);
  await as(A, "authenticated", `select set_device_status('de200000-0000-0000-0000-000000000000', 'offline')`);
  const r = await as(null, null, `select device_code, status from devices order by 1`);
  eq(r.rows.map((x) => x.status), ["connected", "connected", "connected"], "statuses");
});
await check("release_device", async () => {
  await as(A, "authenticated", `select release_device('a1000000-0000-0000-0000-000000000000')`);
  const r = await as(null, null, `select paired_student_id from devices where device_code = 'DOTS-0003'`);
  eq(r.rows, [{ paired_student_id: null }], "released");
  await as(null, null, `update devices set paired_student_id = 'a1000000-0000-0000-0000-000000000000' where device_code = 'DOTS-0001'`);
});
await check("anon can't call the device functions", () =>
  expectError(as(null, "anon", `select claim_device('de300000-0000-0000-0000-000000000000', 'a1000000-0000-0000-0000-000000000000')`), /permission denied/));
await check("anon still reads devices (firmware realtime)", async () => {
  const r = await as(null, "anon", `select count(*)::int as n from devices`);
  eq(r.rows, [{ n: 3 }], "anon rows");
});

// ── 09 word_library ──────────────────────────────────────────────────────────
await check("shared words: readable, not deletable", async () => {
  const r = await as(A, "authenticated", `select word from word_library order by 1`);
  eq(r.rows.map((x) => x.word), ["MINE", "SHARED"], "read");
  const d = await as(A, "authenticated", `delete from word_library where word = 'SHARED' returning id`);
  eq(d.rows.length, 0, "deleted");
  const o = await as(A, "authenticated", `delete from word_library where word = 'MINE' returning id`);
  eq(o.rows.length, 1, "own deleted");
});

// "Save to my Word Bank" (add-word / wordbank/new → lib/word-bank.ts saveWordToBank).
// OLD = the lookup the app used: .eq("word", "CAT").maybeSingle(); NEW = .ilike("word", "CAT").limit(1).
const bankOld = (w) => as(A, "authenticated", `select id from word_library where teacher_id = '${A}' and word = '${w}'`);
const bankNew = (w) => as(A, "authenticated", `select id from word_library where teacher_id = '${A}' and word ilike '${w}' limit 1`);
await check("word bank lookup: OLD misses the teacher's lowercase 'cat' when saving CAT; NEW finds it", async () => {
  await as(A, "authenticated", `insert into word_library (teacher_id, word) values ('${A}', 'cat')`);
  eq([(await bankOld("CAT")).rows.length, (await bankNew("CAT")).rows.length], [0, 1], "OLD / NEW rows");
  await as(null, null, `delete from word_library where teacher_id = '${A}'`);
});
await check("word bank lookup: with 2 copies, OLD gets 2 rows (maybeSingle errors, read as 'not in bank'); NEW gets 1", async () => {
  await as(A, "authenticated", `insert into word_library (teacher_id, word) values ('${A}', 'SUN'), ('${A}', 'SUN')`);
  eq([(await bankOld("SUN")).rows.length, (await bankNew("SUN")).rows.length], [2, 1], "OLD / NEW rows");
  await as(null, null, `delete from word_library where teacher_id = '${A}'`);
});
await check("word bank save: a shared word doesn't count as the teacher's; the teacher's insert passes RLS", async () => {
  eq((await bankNew("SHARED")).rows.length, 0, "shared counted as own");
  const r = await as(A, "authenticated", `insert into word_library (teacher_id, word, category, difficulty)
    values ('${A}', 'SHARED', 'My Words', 'hard') returning word`);
  eq(r.rows, [{ word: "SHARED" }], "saved");
  await expectError(as(A, "authenticated", `insert into word_library (teacher_id, word) values ('${B}', 'X')`), /row-level security/);
  await as(null, null, `delete from word_library where teacher_id = '${A}'`);
});

// ── 10 session_students ──────────────────────────────────────────────────────
await check("can't assign another class's student to your session", () =>
  expectError(as(A, "authenticated", `insert into session_students values ('5a000000-0000-0000-0000-000000000000', 'b1000000-0000-0000-0000-000000000000')`), /row-level security/));
await check("can assign your own student", async () => {
  await as(A, "authenticated", `insert into session_students values ('5a000000-0000-0000-0000-000000000000', 'a2000000-0000-0000-0000-000000000000')`);
});

// ── 11 stats ─────────────────────────────────────────────────────────────────
await check("teacher_student_stats: newest per word, review skipped", async () => {
  const r = await as(A, "authenticated", `select full_name, total, correct, avg_response_ms, streak from teacher_student_stats()`);
  // Ana: CAT = the kept teacher grade, correct (3000 ms), DOG wrong (4000 ms),
  // SUN needs review (skipped). streak: DOG (newest counted) is wrong → 0
  eq(r.rows, [
    { full_name: "Ana", total: 2, correct: 1, avg_response_ms: 3500, streak: 0 },
    { full_name: "Ben", total: 0, correct: 0, avg_response_ms: 0, streak: 0 },
  ], "stats");
});
await check("teacher_student_stats: streak counts newest correct in a row", async () => {
  await as(null, null, `update word_attempts set attempted_at = now() - interval '40 min' where id = 'f4000000-0000-0000-0000-000000000000'`);
  const r = await as(A, "authenticated", `select streak from teacher_student_stats() where full_name = 'Ana'`);
  eq(r.rows, [{ streak: 1 }], "streak");
});
await check("teacher_student_stats: period filter", async () => {
  const r = await as(A, "authenticated", `select total from teacher_student_stats(now() - interval '35 min') where full_name = 'Ana'`);
  eq(r.rows, [{ total: 1 }], "since");
});

// ── 12 reorder ───────────────────────────────────────────────────────────────
await check("reorder saves the whole order", async () => {
  await as(A, "authenticated", `select reorder_session_words('5a000000-0000-0000-0000-000000000000',
    array['13000000-0000-0000-0000-000000000000','11000000-0000-0000-0000-000000000000','12000000-0000-0000-0000-000000000000']::uuid[])`);
  const r = await as(null, null, `select word from session_words where session_id = '5a000000-0000-0000-0000-000000000000' order by order_index`);
  eq(r.rows.map((x) => x.word), ["SUN", "CAT", "DOG"], "order");
});
await check("reorder with a foreign id fails and saves nothing", async () => {
  await expectError(as(A, "authenticated", `select reorder_session_words('5a000000-0000-0000-0000-000000000000',
    array['11000000-0000-0000-0000-000000000000','1b000000-0000-0000-0000-000000000000']::uuid[])`), /reorder/);
  const r = await as(null, null, `select word from session_words where session_id = '5a000000-0000-0000-0000-000000000000' order by order_index`);
  eq(r.rows.map((x) => x.word), ["SUN", "CAT", "DOG"], "unchanged");
});
await check("teacher B can't reorder A's session", () =>
  expectError(as(B, "authenticated", `select reorder_session_words('5a000000-0000-0000-0000-000000000000',
    array['11000000-0000-0000-0000-000000000000']::uuid[])`), /reorder/));

// ── 13 device_secrets ────────────────────────────────────────────────────────
await check("device_secrets is invisible to anon and teachers", async () => {
  await as(null, null, `insert into device_secrets values ('de100000-0000-0000-0000-000000000000', 'abc')`);
  await expectError(as(null, "anon", `select * from device_secrets`), /permission denied/);
  await expectError(as(A, "authenticated", `select * from device_secrets`), /permission denied/);
});

// ── 14 session_words duration ────────────────────────────────────────────────
await check("word time defaults to 10 s and must stay within 5–60 s", async () => {
  const r = await as(null, null, `insert into session_words (session_id, word, order_index)
    values ('5a000000-0000-0000-0000-000000000000', 'BEE', 3) returning duration_seconds`);
  eq(r.rows, [{ duration_seconds: 10 }], "default");
  await as(null, null, `update session_words set duration_seconds = 30 where word = 'BEE' and session_id = '5a000000-0000-0000-0000-000000000000'`);
  await expectError(as(null, null, `update session_words set duration_seconds = 61 where word = 'BEE'`), /session_words_duration_range/);
  await expectError(as(null, null, `update session_words set duration_seconds = 4 where word = 'BEE'`), /session_words_duration_range/);
  await as(null, null, `delete from session_words where word = 'BEE' and session_id = '5a000000-0000-0000-0000-000000000000'`);
});

// ── 15 "No answer" rows (graded_by = 'missed') ───────────────────────────────
const ANA = "a1000000-0000-0000-0000-000000000000";
const BEN = "a2000000-0000-0000-0000-000000000000";
const CAT = "11000000-0000-0000-0000-000000000000";
const missedInsert = (student) => as(A, "authenticated", `insert into word_attempts
    (id, student_id, session_id, session_word_id, word, is_correct, needs_review, graded_by)
  values (gen_random_uuid(), '${student}', '5a000000-0000-0000-0000-000000000000', '${CAT}', 'CAT', false, false, 'missed')
  on conflict (session_word_id, student_id) do nothing`);
await check("a graded_by check that lists values gets 'missed' added", async () => {
  await as(null, null, `alter table word_attempts add constraint wa_graded_by_ck check (graded_by in ('auto', 'teacher'))`);
  await db.exec(readFileSync(join(migDir, "20261022120200_word_attempts_graded_by_missed.sql"), "utf8"));
  const r = await as(null, null, `select conname from pg_constraint where conrelid = 'word_attempts'::regclass and contype = 'c'
    and pg_get_constraintdef(oid) ilike '%graded_by%'`);
  eq(r.rows.map((x) => x.conname), ["word_attempts_graded_by_check"], "checks");
  await expectError(as(null, null, `update word_attempts set graded_by = 'bogus' where id = 'f4000000-0000-0000-0000-000000000000'`), /graded_by_check/);
  await missedInsert(BEN);
  await as(null, null, `delete from word_attempts where student_id = '${BEN}'`);
  await as(null, null, `alter table word_attempts drop constraint word_attempts_graded_by_check`);
});
await check("No answer: saved once per student and word", async () => {
  await missedInsert(BEN);
  await missedInsert(BEN); // a retry from the outbox
  const r = await as(null, null, `select graded_by, is_correct from word_attempts where student_id = '${BEN}'`);
  eq(r.rows, [{ graded_by: "missed", is_correct: false }], "rows");
});
await check("No answer never replaces an answer that's already there", async () => {
  await missedInsert(ANA); // Ana's CAT is the teacher's grade
  const r = await as(null, null, `select graded_by, is_correct from word_attempts where student_id = '${ANA}' and session_word_id = '${CAT}'`);
  eq(r.rows, [{ graded_by: "teacher", is_correct: true }], "Ana's CAT");
});
await check("No answer counts as wrong; a student with only No answer is in the stats", async () => {
  const r = await as(A, "authenticated", `select total, correct from teacher_student_stats() where full_name = 'Ben'`);
  eq(r.rows, [{ total: 1, correct: 0 }], "Ben");
});
await check("teacher can override a No answer row (matched on student + word)", async () => {
  const u = await as(A, "authenticated", `update word_attempts set is_correct = true, needs_review = false, graded_by = 'teacher'
    where session_word_id = '${CAT}' and student_id = '${BEN}' returning id`);
  eq(u.rows.length, 1, "rows");
  const r = await as(A, "authenticated", `select total, correct from teacher_student_stats() where full_name = 'Ben'`);
  eq(r.rows, [{ total: 1, correct: 1 }], "Ben");
  await as(null, null, `delete from word_attempts where student_id = '${BEN}'`);
});

// ── 16 + 25 activities: teachers own them, the admin only hides / unhides ────
// A = Alice (named above), the creator of "Animals"; B = another teacher; D = admin.
const ACT = "ac100000-0000-0000-0000-000000000000";
const ACT2 = "ac200000-0000-0000-0000-000000000000"; // A's empty draft
const visible = async (who, id) => {
  const a = await as(who, "authenticated", `select count(*)::int as n from activities where id = '${id}'`);
  const w = await as(who, "authenticated", `select count(*)::int as n from activity_words where activity_id = '${id}'`);
  return [a.rows[0].n, w.rows[0].n];
};
await check("teacher creates a draft; created_by, author_name and shared (false) are set by the database", async () => {
  const r = await as(A, "authenticated", `insert into activities (id, name, level, created_by, shared, author_name)
    values ('${ACT}', 'Animals', 'easy', '${D}', true, 'Fake') returning status, created_by, published_at, shared, author_name`);
  eq(r.rows, [{ status: "draft", created_by: A, published_at: null, shared: false, author_name: "Alice" }], "row");
});
await check("a new activity can't start as published", () =>
  expectError(as(A, "authenticated", `insert into activities (name, status) values ('X', 'published')`), /must start as a draft/));
await check("an admin can't create an activity", () =>
  expectError(as(D, "authenticated", `insert into activities (name) values ('X')`), /row-level security/));
await check("activity words: A-Z only, 1-40 letters, 5-60 s, default 20 s", async () => {
  const r = await as(A, "authenticated", `insert into activity_words (activity_id, position, word)
    values ('${ACT}', 0, 'CAT') returning duration_seconds`);
  eq(r.rows, [{ duration_seconds: 20 }], "default");
  await as(A, "authenticated", `insert into activity_words (activity_id, position, word, duration_seconds)
    values ('${ACT}', 1, 'DOG', 30), ('${ACT}', 2, 'SUN', 5)`);
  for (const [w, d] of [["cat", 20], ["CAT1", 20], ["", 20], ["A".repeat(41), 20], ["COW", 4], ["COW", 61]]) {
    await expectError(as(A, "authenticated", `insert into activity_words (activity_id, position, word, duration_seconds)
      values ('${ACT}', 9, '${w}', ${d})`), /activity_words_(word_check|duration_range)/);
  }
  await as(A, "authenticated", `insert into activity_words (activity_id, position, word) values ('${ACT}', 9, '${"A".repeat(40)}')`);
  await as(A, "authenticated", `delete from activity_words where activity_id = '${ACT}' and position = 9`);
});
await check("draft words can be reordered in one statement (swap positions)", async () => {
  await as(A, "authenticated", `update activity_words set position = 1 - position where activity_id = '${ACT}' and position in (0, 1)`);
  const r = await as(A, "authenticated", `select word from activity_words where activity_id = '${ACT}' order by position`);
  eq(r.rows.map((x) => x.word), ["DOG", "CAT", "SUN"], "order");
});
await check("a draft: another teacher sees nothing; the admin sees it and its words (overview)", async () => {
  eq([await visible(B, ACT), await visible(D, ACT)], [[0, 0], [1, 3]], "B / admin");
});
await check("a draft with no words can't be published; a draft can't be hidden or shared", async () => {
  await as(A, "authenticated", `insert into activities (id, name) values ('${ACT2}', 'Empty')`);
  await expectError(as(A, "authenticated", `update activities set status = 'published' where id = '${ACT2}'`), /at least one word/);
  await expectError(as(A, "authenticated", `update activities set status = 'hidden' where id = '${ACT2}'`), /Only an admin can hide/);
  await expectError(as(D, "authenticated", `update activities set status = 'hidden' where id = '${ACT2}'`), /admin can only hide or unhide a published/);
  await expectError(as(A, "authenticated", `update activities set shared = true where id = '${ACT}'`), /Only a published activity can be shared/);
  await expectError(as(null, null, `update activities set shared = true where id = '${ACT}'`), /activities_draft_not_shared|Only a published/);
});
await check("an admin can't edit, publish, add words to or delete a teacher's draft", async () => {
  await expectError(as(D, "authenticated", `update activities set name = 'Pets' where id = '${ACT}'`), /admin can only hide/);
  await expectError(as(D, "authenticated", `update activities set status = 'published' where id = '${ACT}'`), /admin can only hide/);
  await expectError(as(D, "authenticated", `insert into activity_words (activity_id, position, word) values ('${ACT}', 9, 'COW')`), /row-level security/);
  const uw = await as(D, "authenticated", `update activity_words set duration_seconds = 9 where activity_id = '${ACT}' returning id`);
  const d = await as(D, "authenticated", `delete from activities where id = '${ACT}' returning id`);
  eq([uw.rows.length, d.rows.length], [0, 0], "rows changed");
});
await check("publish sets published_at; private until shared; shared → another teacher sees it and its author", async () => {
  const p = await as(A, "authenticated", `update activities set status = 'published' where id = '${ACT}' returning published_at, shared`);
  if (!p.rows[0].published_at) throw new Error("published_at not set");
  eq(p.rows[0].shared, false, "shared after publish");
  eq(await visible(B, ACT), [0, 0], "B sees private");
  await as(A, "authenticated", `update activities set shared = true where id = '${ACT}'`);
  eq(await visible(B, ACT), [1, 3], "B sees shared");
  const r = await as(B, "authenticated", `select author_name from activities where id = '${ACT}'`);
  eq(r.rows, [{ author_name: "Alice" }], "author");
});
await check("publish and share in one update", async () => {
  const P = "ac210000-0000-0000-0000-000000000000";
  await as(A, "authenticated", `insert into activities (id, name) values ('${P}', 'One go')`);
  await as(A, "authenticated", `insert into activity_words (activity_id, position, word) values ('${P}', 0, 'GO')`);
  const r = await as(A, "authenticated", `update activities set status = 'published', shared = true where id = '${P}' returning status, shared`);
  eq(r.rows, [{ status: "published", shared: true }], "row");
  await as(null, null, `delete from activities where id = '${P}'`);
});
await check("published: no edits, no word changes, no going back to draft", async () => {
  await expectError(as(A, "authenticated", `update activities set name = 'Pets' where id = '${ACT}'`), /can't be edited/);
  await expectError(as(A, "authenticated", `update activities set published_at = now() - interval '1 day' where id = '${ACT}'`), /can't be edited/);
  await expectError(as(A, "authenticated", `update activities set status = 'draft' where id = '${ACT}'`), /back to draft/);
  await expectError(as(A, "authenticated", `insert into activity_words (activity_id, position, word) values ('${ACT}', 5, 'COW')`), /can't be changed/);
  await expectError(as(A, "authenticated", `update activity_words set duration_seconds = 10 where activity_id = '${ACT}'`), /can't be changed/);
  await expectError(as(A, "authenticated", `delete from activity_words where activity_id = '${ACT}'`), /can't be changed/);
  // the lock holds for the SQL editor / service role too
  await expectError(as(null, null, `update activities set name = 'Pets' where id = '${ACT}'`), /can't be edited/);
  await expectError(as(null, null, `update activity_words set word = 'COW' where activity_id = '${ACT}'`), /can't be changed/);
});
await check("a word can't be moved from a draft into a published activity", async () => {
  await as(A, "authenticated", `insert into activity_words (activity_id, position, word) values ('${ACT2}', 0, 'COW')`);
  return expectError(as(A, "authenticated", `update activity_words set activity_id = '${ACT}', position = 7
    where activity_id = '${ACT2}'`), /can't be changed/);
});
await check("published: its teacher can't delete or hide it; another teacher can't change, share or delete it", async () => {
  const d = await as(A, "authenticated", `delete from activities where id = '${ACT}' returning id`);
  await expectError(as(A, "authenticated", `update activities set status = 'hidden' where id = '${ACT}'`), /Only an admin can hide/);
  const bs = await as(B, "authenticated", `update activities set shared = false where id = '${ACT}' returning id`);
  const bh = await as(B, "authenticated", `update activities set status = 'hidden' where id = '${ACT}' returning id`);
  const bd = await as(B, "authenticated", `delete from activities where id = '${ACT}' returning id`);
  eq([d.rows.length, bs.rows.length, bh.rows.length, bd.rows.length], [0, 0, 0, 0], "rows changed");
});
await check("an admin can't delete a published activity or change its sharing", async () => {
  const d = await as(D, "authenticated", `delete from activities where id = '${ACT}' returning id`);
  eq(d.rows.length, 0, "rows deleted");
  await expectError(as(D, "authenticated", `update activities set shared = false where id = '${ACT}'`), /admin can only hide/);
});
await check("admin hides: hidden_at / hidden_by set; others stop seeing it; its teacher sees it but can't share, unhide or duplicate", async () => {
  const before = await as(null, null, `select published_at from activities where id = '${ACT}'`);
  const h = await as(D, "authenticated", `update activities set status = 'hidden' where id = '${ACT}' returning hidden_by, hidden_at is not null as at`);
  eq(h.rows, [{ hidden_by: D, at: true }], "hidden row");
  eq([await visible(B, ACT), await visible(A, ACT)], [[0, 0], [1, 3]], "B / A see");
  await expectError(as(A, "authenticated", `update activities set shared = false where id = '${ACT}'`), /Only a published activity can be shared/);
  await expectError(as(A, "authenticated", `update activities set status = 'published' where id = '${ACT}'`), /Only an admin can hide/);
  await expectError(as(A, "authenticated", `select duplicate_activity('${ACT}')`), /hidden activity can't be duplicated/);
  await expectError(as(D, "authenticated", `update activities set status = 'draft' where id = '${ACT}'`), /admin can only hide|back to draft/);
  const u = await as(D, "authenticated", `update activities set status = 'published' where id = '${ACT}'
    returning hidden_by, hidden_at, shared`);
  eq(u.rows, [{ hidden_by: null, hidden_at: null, shared: true }], "unhidden");
  const after = await as(null, null, `select published_at from activities where id = '${ACT}'`);
  eq(String(after.rows[0].published_at), String(before.rows[0].published_at), "published_at");
  eq(await visible(B, ACT), [1, 3], "B sees it again");
});
await check("a teacher deletes their own draft; its words go with it", async () => {
  const d = await as(A, "authenticated", `delete from activities where id = '${ACT2}' returning id`);
  eq(d.rows.length, 1, "deleted");
  const w = await as(null, null, `select count(*)::int as n from activity_words where activity_id = '${ACT2}'`);
  eq(w.rows, [{ n: 0 }], "words left");
});
await check("deleting the creator's profile keeps the published activity (created_by → null, author_name kept)", async () => {
  const E = "eeeeeeee-0000-0000-0000-000000000000";
  await as(null, null, `insert into profiles (id, role, full_name) values ('${E}', 'teacher', ' Eve ')`);
  await as(E, "authenticated", `insert into activities (id, name) values ('ac300000-0000-0000-0000-000000000000', 'Temp')`);
  await as(E, "authenticated", `insert into activity_words (activity_id, position, word) values ('ac300000-0000-0000-0000-000000000000', 0, 'HI')`);
  await as(E, "authenticated", `update activities set status = 'published' where id = 'ac300000-0000-0000-0000-000000000000'`);
  await as(null, null, `delete from profiles where id = '${E}'`);
  const r = await as(null, null, `select status, created_by, author_name from activities where id = 'ac300000-0000-0000-0000-000000000000'`);
  eq(r.rows, [{ status: "published", created_by: null, author_name: "Eve" }], "row");
  await as(null, null, `delete from activities where id = 'ac300000-0000-0000-0000-000000000000'`); // SQL editor may delete; words cascade
});
await check("anon can't read activities", () =>
  expectError(as(null, "anon", `select * from activities`), /permission denied/));

// ── 17 + 25 duplicate_activity ───────────────────────────────────────────────
await check("duplicate a published activity → the teacher's private draft with the same words", async () => {
  const r = await as(A, "authenticated", `select duplicate_activity('${ACT}') as id`);
  const id = r.rows[0].id;
  const a = await as(null, null, `select name, level, status, created_by, published_at, shared, author_name from activities where id = '${id}'`);
  eq(a.rows, [{ name: "Animals (copy)", level: "easy", status: "draft", created_by: A, published_at: null, shared: false, author_name: "Alice" }], "copy");
  const w = await as(null, null, `select position, word, duration_seconds from activity_words where activity_id = '${id}' order by position`);
  eq(w.rows, [
    { position: 0, word: "DOG", duration_seconds: 30 },
    { position: 1, word: "CAT", duration_seconds: 20 },
    { position: 2, word: "SUN", duration_seconds: 5 },
  ], "words");
  await as(A, "authenticated", `update activities set name = 'Pets' where id = '${id}'`);
  await as(A, "authenticated", `update activity_words set word = 'COW' where activity_id = '${id}' and position = 0`);
  const o = await as(null, null, `select word from activity_words where activity_id = '${ACT}' order by position`);
  eq(o.rows.map((x) => x.word), ["DOG", "CAT", "SUN"], "original unchanged");
  await as(A, "authenticated", `delete from activities where id = '${id}'`);
});
await check("duplicate keeps the name within 100 characters", async () => {
  await as(A, "authenticated", `insert into activities (id, name) values ('ac400000-0000-0000-0000-000000000000', '${"N".repeat(100)}')`);
  const r = await as(A, "authenticated", `select duplicate_activity('ac400000-0000-0000-0000-000000000000') as id`);
  const a = await as(null, null, `select char_length(name)::int as n, right(name, 7) as tail from activities where id = '${r.rows[0].id}'`);
  eq(a.rows, [{ n: 100, tail: " (copy)" }], "name");
  await as(null, null, `delete from activities where id in ('ac400000-0000-0000-0000-000000000000', '${r.rows[0].id}')`);
});
await check("duplicate: another teacher's copy of a shared one is their private draft; admin refused; unknown id refused; anon can't call it", async () => {
  const id = (await as(B, "authenticated", `select duplicate_activity('${ACT}') as id`)).rows[0].id;
  const a = await as(null, null, `select status, shared, created_by, author_name,
    (select count(*)::int from activity_words where activity_id = '${id}') as words from activities where id = '${id}'`);
  eq(a.rows, [{ status: "draft", shared: false, created_by: B, author_name: null, words: 3 }], "copy (B has no name)");
  await as(B, "authenticated", `delete from activities where id = '${id}'`);
  await expectError(as(D, "authenticated", `select duplicate_activity('${ACT}')`), /Only a teacher/);
  await expectError(as(A, "authenticated", `select duplicate_activity(gen_random_uuid())`), /No such activity/);
  await expectError(as(null, "anon", `select duplicate_activity('${ACT}')`), /permission denied/);
  const n = await as(null, null, `select count(*)::int as n from activities`);
  eq(n.rows, [{ n: 1 }], "no stray copies");
});

// ── 18 sessions: type 'activity' + columns ───────────────────────────────────
await check("session type: manual, word_list, activity allowed; live_session still refused (app fallback)", async () => {
  const r = await as(A, "authenticated", `insert into sessions (teacher_id, name, type) values
    ('${A}', 'm', 'manual'), ('${A}', 'w', 'word_list'), ('${A}', 'a', 'activity') returning current_index, activity_id`);
  eq(r.rows, [0, 0, 0].map((n) => ({ current_index: n, activity_id: null })), "rows");
  await expectError(as(A, "authenticated", `insert into sessions (teacher_id, name, type) values ('${A}', 'x', 'live_session')`), /sessions_type_check/);
  await expectError(as(A, "authenticated", `insert into sessions (teacher_id, name, type) values ('${A}', 'x', 'timed_sequence')`), /sessions_type_check/);
  await expectError(as(A, "authenticated", `update sessions set current_index = -1 where name = 'a'`), /sessions_current_index_check/);
  await as(null, null, `delete from sessions where name in ('m', 'w', 'a')`);
});
await check("deleting an activity keeps the session and its copied name and author (activity_id → null)", async () => {
  await as(A, "authenticated", `insert into activities (id, name) values ('ac500000-0000-0000-0000-000000000000', 'Gone')`);
  await as(A, "authenticated", `insert into activity_words (activity_id, position, word) values ('ac500000-0000-0000-0000-000000000000', 0, 'GO')`);
  await as(A, "authenticated", `update activities set status = 'published' where id = 'ac500000-0000-0000-0000-000000000000'`);
  await as(null, null, `insert into sessions (id, teacher_id, name, type, status, activity_id, activity_name, activity_author)
    values ('5c000000-0000-0000-0000-000000000000', '${A}', 'S', 'activity', 'finished', 'ac500000-0000-0000-0000-000000000000', 'Gone', 'Alice')`);
  await as(null, null, `delete from activities where id = 'ac500000-0000-0000-0000-000000000000'`);
  const r = await as(null, null, `select type, status, activity_id, activity_name, activity_author from sessions where id = '5c000000-0000-0000-0000-000000000000'`);
  eq(r.rows, [{ type: "activity", status: "finished", activity_id: null, activity_name: "Gone", activity_author: "Alice" }], "session");
  await as(null, null, `delete from sessions where id = '5c000000-0000-0000-0000-000000000000'`);
});

// ── 19 start_activity_session ────────────────────────────────────────────────
const SA = "5d000000-0000-0000-0000-000000000000"; // A's pending session
const startAct = (who, sess, act) => as(who, "authenticated", `select start_activity_session('${sess}', '${act}') as n`);
const sessionWords = (sess) => as(null, null,
  `select word, order_index, duration_seconds from session_words where session_id = '${sess}' order by order_index`);
await check("start: copies the words in order with their times, marks the session, copies name + author", async () => {
  await as(null, null, `insert into sessions (id, teacher_id, name) values ('${SA}', '${A}', 'Act run')`);
  const r = await startAct(A, SA, ACT);
  eq(r.rows, [{ n: 3 }], "returned");
  eq((await sessionWords(SA)).rows, [
    { word: "DOG", order_index: 0, duration_seconds: 30 },
    { word: "CAT", order_index: 1, duration_seconds: 20 },
    { word: "SUN", order_index: 2, duration_seconds: 5 },
  ], "session words");
  const s = await as(null, null, `select type, status, activity_id, activity_name, activity_author, current_index from sessions where id = '${SA}'`);
  eq(s.rows, [{ type: "activity", status: "pending", activity_id: ACT, activity_name: "Animals", activity_author: "Alice", current_index: 0 }], "session");
});
await check("start: a retry does nothing and returns the count again", async () => {
  eq((await startAct(A, SA, ACT)).rows, [{ n: 3 }], "returned");
  eq((await sessionWords(SA)).rows.length, 3, "words");
});
await check("start: another activity on a session that has words is refused", async () => {
  const id = (await as(A, "authenticated", `select duplicate_activity('${ACT}') as id`)).rows[0].id;
  await as(A, "authenticated", `update activities set status = 'published' where id = '${id}'`);
  await expectError(startAct(A, SA, id), /already has words/);
  await as(null, null, `delete from activities where id = '${id}'`);
});
await check("start: only the session's teacher; an admin never", async () => {
  await expectError(startAct(B, SA, ACT), /Not your session/);
  await expectError(startAct(D, SA, ACT), /Only a teacher can start/);
  await expectError(startAct(A, "00000000-0000-0000-0000-000000000000", ACT), /Not your session/);
  await expectError(as(null, "anon", `select start_activity_session('${SA}', '${ACT}')`), /permission denied/);
  await expectError(as(null, null, `select start_activity_session('${SA}', '${ACT}')`), /Not signed in/);
});
await check("start: draft / hidden / unknown activity refused, nothing copied", async () => {
  const S2 = "5e000000-0000-0000-0000-000000000000";
  await as(null, null, `insert into sessions (id, teacher_id, name) values ('${S2}', '${A}', 'Other')`);
  const draft = (await as(A, "authenticated", `select duplicate_activity('${ACT}') as id`)).rows[0].id;
  await expectError(startAct(A, S2, draft), /Only a published activity/);
  await as(D, "authenticated", `update activities set status = 'hidden' where id = '${ACT}'`);
  await expectError(startAct(A, S2, ACT), /Only a published activity/);
  await as(D, "authenticated", `update activities set status = 'published' where id = '${ACT}'`);
  await expectError(startAct(A, S2, "00000000-0000-0000-0000-000000000000"), /Only a published activity/);
  eq((await sessionWords(S2)).rows.length, 0, "words");
  const s = await as(null, null, `select type, activity_id from sessions where id = '${S2}'`);
  eq(s.rows, [{ type: "manual", activity_id: null }], "session unchanged");
  await as(null, null, `delete from activities where id = '${draft}'`);
  await as(null, null, `delete from sessions where id = '${S2}'`);
});
await check("start: a session that has started, or already has words, is refused", async () => {
  await expectError(startAct(A, "5a000000-0000-0000-0000-000000000000", ACT), /already started/); // in_progress
  const S3 = "5f000000-0000-0000-0000-000000000000";
  await as(null, null, `insert into sessions (id, teacher_id, name) values ('${S3}', '${A}', 'Has words')`);
  await as(null, null, `insert into session_words (session_id, word, order_index) values ('${S3}', 'BEE', 0)`);
  await expectError(startAct(A, S3, ACT), /already has words/);
  await as(null, null, `delete from sessions where id = '${S3}'`);
});
await check("start: gaps in positions → order_index 0, 1, 2", async () => {
  const G = "ac600000-0000-0000-0000-000000000000", S4 = "5f100000-0000-0000-0000-000000000000";
  await as(A, "authenticated", `insert into activities (id, name) values ('${G}', 'Gaps')`);
  await as(A, "authenticated", `insert into activity_words (activity_id, position, word) values ('${G}', 10, 'B'), ('${G}', 2, 'A'), ('${G}', 40, 'C')`);
  await as(A, "authenticated", `update activities set status = 'published' where id = '${G}'`);
  await as(null, null, `insert into sessions (id, teacher_id, name) values ('${S4}', '${A}', 'Gaps run')`);
  await startAct(A, S4, G);
  eq((await sessionWords(S4)).rows.map((x) => [x.word, x.order_index]), [["A", 0], ["B", 1], ["C", 2]], "order");
});
await check("hiding, then deleting, an activity leaves the session, its words and answers alone", async () => {
  const G = "ac600000-0000-0000-0000-000000000000", S4 = "5f100000-0000-0000-0000-000000000000";
  const sw = (await as(null, null, `select id from session_words where session_id = '${S4}' and order_index = 0`)).rows[0].id;
  await as(null, null, `insert into word_attempts (student_id, session_id, session_word_id, word, is_correct, audio_path)
    values ('${ANA}', '${S4}', '${sw}', 'A', true, '${S4}/${ANA}/1_a.wav')`);
  await as(D, "authenticated", `update activities set status = 'hidden' where id = '${G}'`);
  await as(null, null, `delete from activities where id = '${G}'`);
  const s = await as(null, null, `select activity_id, activity_name from sessions where id = '${S4}'`);
  eq(s.rows, [{ activity_id: null, activity_name: "Gaps" }], "session");
  eq((await sessionWords(S4)).rows.map((x) => x.word), ["A", "B", "C"], "words");
  const w = await as(null, null, `select word, is_correct, audio_path from word_attempts where session_id = '${S4}'`);
  eq(w.rows, [{ word: "A", is_correct: true, audio_path: `${S4}/${ANA}/1_a.wav` }], "answers");
  await as(null, null, `delete from word_attempts where session_id = '${S4}'`);
  await as(null, null, `delete from sessions where id = '${S4}'`);
});

// ── 20 answer_attempts ───────────────────────────────────────────────────────
const SW_A = "11000000-0000-0000-0000-000000000000"; // CAT in A's session 5a
const SW_B = "1b000000-0000-0000-0000-000000000000"; // BEE in B's session 5b
const BEA = "b1000000-0000-0000-0000-000000000000";
await check("answer_attempts: the service role inserts", async () => {
  await as(null, "service_role", `insert into answer_attempts (session_word_id, student_id, attempt_no, result, transcript)
    values ('${SW_A}', '${ANA}', 1, 'wrong', 'cap'), ('${SW_A}', '${ANA}', 2, 'correct', 'cat'),
           ('${SW_B}', '${BEA}', 1, 'review', '')`);
});
await check("answer_attempts: one row per try; result must be correct / wrong / review", async () => {
  await expectError(as(null, "service_role", `insert into answer_attempts (session_word_id, student_id, attempt_no, result)
    values ('${SW_A}', '${ANA}', 2, 'wrong')`), /answer_attempts_one_per_try/);
  await expectError(as(null, "service_role", `insert into answer_attempts (session_word_id, student_id, attempt_no, result)
    values ('${SW_A}', '${ANA}', 3, 'missed')`), /answer_attempts_result_check/);
  await expectError(as(null, "service_role", `insert into answer_attempts (session_word_id, student_id, attempt_no, result)
    values ('${SW_A}', '${ANA}', 0, 'wrong')`), /answer_attempts_attempt_no_check/);
  await expectError(as(null, "service_role", `insert into answer_attempts (session_word_id, student_id, attempt_no, result)
    values ('00000000-0000-0000-0000-000000000000', '${ANA}', 1, 'wrong')`), /foreign key/);
});
await check("answer_attempts: the session's teacher reads theirs, admin reads all, other teacher none", async () => {
  const a = await as(A, "authenticated", `select attempt_no, result from answer_attempts order by attempt_no`);
  eq(a.rows, [{ attempt_no: 1, result: "wrong" }, { attempt_no: 2, result: "correct" }], "teacher A");
  const b = await as(B, "authenticated", `select count(*)::int as n from answer_attempts where student_id = '${ANA}'`);
  eq(b.rows, [{ n: 0 }], "teacher B sees A's");
  const d = await as(D, "authenticated", `select count(*)::int as n from answer_attempts`);
  eq(d.rows, [{ n: 3 }], "admin");
});
await check("answer_attempts: teachers and admins can't write, anon can't read", async () => {
  await expectError(as(A, "authenticated", `insert into answer_attempts (session_word_id, student_id, attempt_no, result)
    values ('${SW_A}', '${ANA}', 9, 'correct')`), /permission denied/);
  await expectError(as(A, "authenticated", `update answer_attempts set result = 'correct'`), /permission denied/);
  await expectError(as(D, "authenticated", `delete from answer_attempts`), /permission denied/);
  await expectError(as(null, "anon", `select * from answer_attempts`), /permission denied/);
});
await check("answer_attempts: deleting a session deletes its tries, never blocks the delete", async () => {
  const S = "5f200000-0000-0000-0000-000000000000", W = "1f200000-0000-0000-0000-000000000000";
  await as(null, null, `insert into sessions (id, teacher_id, name) values ('${S}', '${A}', 'Temp')`);
  await as(null, null, `insert into session_words (id, session_id, word, order_index) values ('${W}', '${S}', 'HI', 0)`);
  await as(null, "service_role", `insert into answer_attempts (session_word_id, student_id, attempt_no, result) values ('${W}', '${ANA}', 1, 'wrong')`);
  const d = await as(A, "authenticated", `delete from sessions where id = '${S}' returning id`);
  eq(d.rows.length, 1, "session deleted");
  const n = await as(null, null, `select count(*)::int as n from answer_attempts where session_word_id = '${W}'`);
  eq(n.rows, [{ n: 0 }], "tries left");
});

// ── 21 word_attempts: tries, re-grade columns, checks, FK ────────────────────
const M21 = "20261111120600_word_attempts_tries_regrade.sql";
await check("migration 21 runs a second time (restores the checks the 15 re-run test removed)", async () => {
  await db.exec(readFileSync(join(migDir, M21), "utf8"));
  const r = await as(null, null, `select conname from pg_constraint where conrelid = 'word_attempts'::regclass
    and contype in ('c', 'f') order by 1`);
  eq(r.rows.map((x) => x.conname), [
    "word_attempts_graded_by_check", "word_attempts_original_graded_by_check", "word_attempts_regraded_by_fkey",
    "word_attempts_session_id_fkey", "word_attempts_session_word_id_fkey", "word_attempts_tries_check"], "constraints");
});
await check("graded_by: null, auto, teacher, missed, skipped allowed; anything else refused", async () => {
  for (const g of ["auto", "teacher", "missed", "skipped"]) {
    await as(null, null, `update word_attempts set graded_by = '${g}' where id = 'f4000000-0000-0000-0000-000000000000'`);
  }
  await as(null, null, `update word_attempts set graded_by = null where id = 'f4000000-0000-0000-0000-000000000000'`);
  await expectError(as(null, null, `update word_attempts set graded_by = 'bogus' where id = 'f4000000-0000-0000-0000-000000000000'`), /word_attempts_graded_by_check/);
  // (migration 22 keeps the re-grade columns from being written, so test the check without it)
  await db.exec(`alter table word_attempts disable trigger word_attempts_grading_lock`);
  try {
    await expectError(as(null, null, `update word_attempts set original_graded_by = 'bogus' where id = 'f4000000-0000-0000-0000-000000000000'`), /original_graded_by_check/);
  } finally { await db.exec(`alter table word_attempts enable trigger word_attempts_grading_lock`); }
  await expectError(as(null, null, `update word_attempts set tries = -1 where id = 'f4000000-0000-0000-0000-000000000000'`), /tries_check/);
  await as(null, null, `update word_attempts set graded_by = 'auto' where id = 'f4000000-0000-0000-0000-000000000000'`);
});
await check("tries: 0 by default, 1 for an existing row with a recording", async () => {
  await as(null, null, `insert into word_attempts (id, student_id, session_id, session_word_id, word, is_correct, audio_path)
    values ('f7000000-0000-0000-0000-000000000000', '${BEN}', '5a000000-0000-0000-0000-000000000000', '${SW_A}', 'CAT', false, 'x/y/1_cat.wav')`);
  eq((await as(null, null, `select tries from word_attempts where id = 'f7000000-0000-0000-0000-000000000000'`)).rows, [{ tries: 0 }], "new row");
  await db.exec(readFileSync(join(migDir, M21), "utf8"));
  const r = await as(null, null, `select id, tries from word_attempts where id in ('f7000000-0000-0000-0000-000000000000', 'f4000000-0000-0000-0000-000000000000') order by id`);
  eq(r.rows.map((x) => x.tries), [0, 1], "f4 (no recording) / f7 (recording)");
  await as(null, null, `delete from word_attempts where id = 'f7000000-0000-0000-0000-000000000000'`);
});
await check("session_word_id must be a real word", () =>
  expectError(as(null, null, `insert into word_attempts (student_id, session_word_id, word, is_correct)
    values ('${BEN}', '00000000-0000-0000-0000-000000000000', 'X', false)`), /word_attempts_session_word_id_fkey/));
await check("deleting a session keeps its answers (word + session ids emptied) and the stats don't change", async () => {
  const S = "5f300000-0000-0000-0000-000000000000", W1 = "1f310000-0000-0000-0000-000000000000", W2 = "1f320000-0000-0000-0000-000000000000";
  await as(null, null, `insert into sessions (id, teacher_id, name, status) values ('${S}', '${A}', 'Old', 'finished')`);
  await as(null, null, `insert into session_words (id, session_id, word, order_index) values ('${W1}', '${S}', 'HI', 0), ('${W2}', '${S}', 'GO', 1)`);
  await as(null, null, `insert into word_attempts (student_id, session_id, session_word_id, word, is_correct, response_time_ms, graded_by) values
    ('${BEN}', '${S}', '${W1}', 'HI', true, 1000, 'auto'), ('${BEN}', '${S}', '${W2}', 'GO', false, 3000, 'missed')`);
  await as(null, "service_role", `insert into answer_attempts (session_word_id, student_id, attempt_no, result) values ('${W1}', '${BEN}', 1, 'correct')`);
  const stats = () => as(A, "authenticated", `select total, correct, avg_response_ms, streak from teacher_student_stats() where full_name = 'Ben'`);
  const before = (await stats()).rows;
  eq(before, [{ total: 2, correct: 1, avg_response_ms: 2000, streak: 0 }], "before");
  const d = await as(A, "authenticated", `delete from sessions where id = '${S}' returning id`);
  eq(d.rows.length, 1, "deleted");
  eq((await stats()).rows, before, "stats after delete");
  const r = await as(null, null, `select word, session_id, session_word_id from word_attempts where student_id = '${BEN}' order by word`);
  eq(r.rows, [{ word: "GO", session_id: null, session_word_id: null }, { word: "HI", session_id: null, session_word_id: null }], "kept rows");
  const t = await as(null, null, `select count(*)::int as n from answer_attempts where student_id = '${BEN}'`);
  eq(t.rows, [{ n: 0 }], "tries removed with the words");
  await as(null, null, `delete from word_attempts where student_id = '${BEN}'`);
});

// ── 22 grading lock ──────────────────────────────────────────────────────────
// Session L (A's, in_progress) with words L1..L6; Ana answers.
const L = "5f400000-0000-0000-0000-000000000000";
const LW = (n) => `1f40000${n}-0000-0000-0000-000000000000`;
const LA = (n) => `fa40000${n}-0000-0000-0000-000000000000`; // Ana's row for word n
const row = async (n) => (await as(null, null, `select is_correct, needs_review, graded_by, tries, transcript,
  original_is_correct, original_graded_by, regraded_by, regraded_at is not null as regraded from word_attempts where id = '${LA(n)}'`)).rows[0];
// what grade-answer sends for a new voice answer
const voice = (n, result, tries, who = null) => as(who, who ? "authenticated" : null, `update word_attempts set
  is_correct = ${result === "correct" || result === "review-but-matched"}, needs_review = ${result.startsWith("review")},
  graded_by = 'auto', transcript = '${result} #${tries}', tries = ${tries}, attempted_at = now() where id = '${LA(n)}'`);
const teacherGrade = (n, correct) => as(A, "authenticated", `update word_attempts
  set is_correct = ${correct}, needs_review = false, graded_by = 'teacher' where id = '${LA(n)}' returning id`);
await check("lock setup: session + device answers", async () => {
  await as(null, null, `insert into sessions (id, teacher_id, name, status) values ('${L}', '${A}', 'Lock', 'in_progress')`);
  for (let n = 1; n <= 6; n++) {
    await as(null, null, `insert into session_words (id, session_id, word, order_index) values ('${LW(n)}', '${L}', 'W${n}', ${n})`);
  }
  // 1 voice correct, 2 voice wrong, 3 voice review, 4 missed, 5 skipped, 6 teacher
  await as(null, "service_role", `insert into word_attempts (id, student_id, session_id, session_word_id, word, is_correct, needs_review, graded_by, tries) values
    ('${LA(1)}', '${ANA}', '${L}', '${LW(1)}', 'W1', true,  false, 'auto', 1),
    ('${LA(2)}', '${ANA}', '${L}', '${LW(2)}', 'W2', false, false, 'auto', 1),
    ('${LA(3)}', '${ANA}', '${L}', '${LW(3)}', 'W3', true,  true,  'auto', 1),
    ('${LA(4)}', '${ANA}', '${L}', '${LW(4)}', 'W4', false, false, 'missed', 0),
    ('${LA(5)}', '${ANA}', '${L}', '${LW(5)}', 'W5', false, false, 'skipped', 0),
    ('${LA(6)}', '${ANA}', '${L}', '${LW(6)}', 'W6', true,  false, 'teacher', 0)`);
});
await check("teacher can't create a voice row (explicit 'auto' or the column default)", async () => {
  await expectError(as(A, "authenticated", `insert into word_attempts (student_id, session_id, word, is_correct, graded_by)
    values ('${BEN}', '${L}', 'X', true, 'auto')`), /Only the device/);
  await expectError(as(A, "authenticated", `insert into word_attempts (student_id, session_id, word, is_correct)
    values ('${BEN}', '${L}', 'X', true)`), /Only the device/);
});
await check("teacher insert: tries forced to 0, re-grade columns empty", async () => {
  const r = await as(A, "authenticated", `insert into word_attempts (student_id, session_id, word, is_correct, graded_by, tries, original_is_correct, regraded_at)
    values ('${BEN}', '${L}', 'X', true, 'teacher', 7, false, now()) returning tries, original_is_correct, regraded_at`);
  eq(r.rows, [{ tries: 0, original_is_correct: null, regraded_at: null }], "row");
  await as(null, null, `delete from word_attempts where student_id = '${BEN}'`);
});
await check("active session: teacher can't change voice rows (correct, wrong, review)", async () => {
  for (const n of [1, 2, 3]) {
    await expectError(teacherGrade(n, n !== 1), /locked until the session ends/);
  }
  await expectError(as(A, "authenticated", `update word_attempts set needs_review = false where id = '${LA(3)}'`), /locked until/);
});
await check("active session: missed / skipped / teacher rows stay editable, no re-grade history", async () => {
  for (const n of [4, 5, 6]) eq((await teacherGrade(n, n !== 6)).rows.length, 1, `row ${n}`);
  const r = await row(4);
  eq([r.graded_by, r.is_correct, r.original_is_correct, r.regraded], ["teacher", true, null, false], "W4");
  // the app's own hand grade flow on a voice row: the insert is skipped, the update refused
  await as(A, "authenticated", `insert into word_attempts (id, student_id, session_id, session_word_id, word, is_correct, graded_by)
    values (gen_random_uuid(), '${ANA}', '${L}', '${LW(2)}', 'W2', true, 'teacher') on conflict (session_word_id, student_id) do nothing`);
  await expectError(as(A, "authenticated", `update word_attempts set is_correct = true, needs_review = false, graded_by = 'teacher'
    where session_word_id = '${LW(2)}' and student_id = '${ANA}'`), /locked until/);
});
await check("teacher can only change the grade; tries / re-grade columns silently kept", async () => {
  await expectError(as(A, "authenticated", `update word_attempts set transcript = 'x' where id = '${LA(6)}'`), /only change the grade/);
  await expectError(as(A, "authenticated", `update word_attempts set word = 'X' where id = '${LA(6)}'`), /only change the grade/);
  await expectError(as(A, "authenticated", `update word_attempts set session_id = null where id = '${LA(1)}'`), /only change the grade/);
  await expectError(as(A, "authenticated", `update word_attempts set graded_by = 'auto' where id = '${LA(6)}'`), /Only the device/);
  await as(A, "authenticated", `update word_attempts set tries = 9, regraded_at = now(), original_is_correct = false where id = '${LA(6)}'`);
  const r = await row(6);
  eq([r.tries, r.regraded, r.original_is_correct], [0, false, null], "W6");
});
await check("device: unlimited retries while not correct (wrong → review → wrong)", async () => {
  await voice(2, "review", 2);
  await voice(2, "wrong", 3);
  const r = await row(2);
  eq([r.is_correct, r.needs_review, r.graded_by, r.tries, r.transcript], [false, false, "auto", 3, "wrong #3"], "W2");
});
await check("device: a review row with is_correct = true does NOT lock", async () => {
  await voice(3, "wrong", 2);
  eq((await row(3)).transcript, "wrong #2", "W3 replaced");
  await voice(3, "review-but-matched", 3);
  await voice(3, "correct", 4);
  const r = await row(3);
  eq([r.is_correct, r.needs_review, r.tries], [true, false, 4], "W3 now correct");
});
await check("device: voice-correct locks; a later voice answer is refused (DT001), tries may still go up", async () => {
  const e = await expectError(voice(1, "wrong", 2), /already correct/);
  const code = await db.query(`do $$ begin update word_attempts set is_correct = false where id = '${LA(1)}'; end $$`).catch((x) => x.code);
  eq(code, "DT001", "SQLSTATE");
  await as(null, null, `update word_attempts set tries = 2 where id = '${LA(1)}'`);
  const r = await row(1);
  eq([r.is_correct, r.graded_by, r.tries, r.transcript], [true, "auto", 2, null], "W1 kept");
  return e;
});
await check("device: replaces missed / skipped rows; keeps (adds to) a teacher's grade", async () => {
  await as(null, null, `update word_attempts set graded_by = 'missed', is_correct = false where id = '${LA(4)}'`); // back to No answer
  await voice(4, "wrong", 1);
  await as(null, null, `update word_attempts set graded_by = 'skipped', is_correct = false where id = '${LA(5)}'`);
  await voice(5, "correct", 1);
  await as(null, "service_role", `update word_attempts set transcript = 'heard', tries = 1 where id = '${LA(6)}'`);
  const r = [await row(4), await row(5), await row(6)].map((x) => [x.graded_by, x.is_correct]);
  eq(r, [["auto", false], ["auto", true], ["teacher", false]], "W4 W5 W6 (W6 = the teacher's 'wrong' from above)");
});
await check("the existing AFTER trigger still runs for allowed changes only", async () => {
  // stand-in for the live trg_log_teacher_grade (AFTER INSERT / UPDATE)
  await db.exec(`create table grade_log (wa uuid);
    create or replace function log_grade() returns trigger language plpgsql as $f$ begin
      if new.graded_by = 'teacher' then insert into grade_log values (new.id); end if; return new; end $f$;
    create trigger trg_log_teacher_grade after insert or update on word_attempts for each row execute function log_grade();
    grant all on grade_log to authenticated;`);
  await teacherGrade(6, false);                                   // allowed → logged
  await expectError(teacherGrade(2, true), /locked until/);       // refused → not logged
  const r = await as(null, null, `select wa from grade_log`);
  eq(r.rows.map((x) => x.wa), [LA(6)], "logged");
  await db.exec(`drop trigger trg_log_teacher_grade on word_attempts; drop table grade_log; drop function log_grade()`);
});
await check("session ended: first re-grade saves the original, later ones don't change it", async () => {
  await as(A, "authenticated", `update sessions set status = 'finished' where id = '${L}'`);
  eq((await teacherGrade(1, false)).rows.length, 1, "re-graded");
  let r = await row(1);
  eq([r.is_correct, r.graded_by, r.original_is_correct, r.original_graded_by, r.regraded_by, r.regraded],
     [false, "teacher", true, "auto", A, true], "after 1st");
  const at1 = (await as(null, null, `select regraded_at from word_attempts where id = '${LA(1)}'`)).rows[0].regraded_at;
  await teacherGrade(1, true);
  await as(A, "authenticated", `update word_attempts set is_correct = false, needs_review = true where id = '${LA(1)}'`);
  r = await row(1);
  const at2 = (await as(null, null, `select regraded_at from word_attempts where id = '${LA(1)}'`)).rows[0].regraded_at;
  eq([r.is_correct, r.needs_review, r.original_is_correct, r.original_graded_by, String(at2)],
     [false, true, true, "auto", String(at1)], "after 3rd");
});
await check("session ended: a voice row changed without graded_by becomes 'teacher' (re-grade recorded)", async () => {
  await as(A, "authenticated", `update word_attempts set is_correct = true where id = '${LA(2)}'`);
  const r = await row(2);
  eq([r.is_correct, r.graded_by, r.original_is_correct, r.original_graded_by], [true, "teacher", false, "auto"], "W2");
});
await check("session ended: the correct lock still holds for the device", async () => {
  await expectError(voice(5, "wrong", 2), /already correct/); // W5: voice-correct
  eq((await row(5)).is_correct, true, "W5 kept");
});
await check("SQL editor / device can't write the re-grade columns either", async () => {
  await as(null, null, `update word_attempts set original_is_correct = null, regraded_at = null where id = '${LA(1)}'`);
  const r = await row(1);
  eq([r.original_is_correct, r.regraded], [true, true], "kept");
});
await check("deleting the re-grader's profile empties regraded_by, keeps the rest", async () => {
  const E = "eeeeeeee-0000-0000-0000-000000000000", ST = "e1000000-0000-0000-0000-000000000000";
  await as(null, null, `insert into profiles (id, role) values ('${E}', 'teacher')`);
  await as(null, null, `insert into students (id, teacher_id, full_name) values ('${ST}', '${E}', 'Eve')`);
  await as(null, null, `insert into word_attempts (id, student_id, session_id, session_word_id, word, is_correct, graded_by)
    values ('fe000000-0000-0000-0000-000000000000', '${ST}', '${L}', '${LW(1)}', 'W1', true, 'auto')`);
  await as(E, "authenticated", `update word_attempts set is_correct = false, graded_by = 'teacher' where id = 'fe000000-0000-0000-0000-000000000000'`);
  await as(null, null, `delete from profiles where id = '${E}'`);
  const r = await as(null, null, `select is_correct, original_is_correct, regraded_by, regraded_at is not null as at from word_attempts where id = 'fe000000-0000-0000-0000-000000000000'`);
  eq(r.rows, [{ is_correct: false, original_is_correct: true, regraded_by: null, at: true }], "row");
  await as(null, null, `delete from students where id = '${ST}'`);
  await as(null, null, `delete from word_attempts where id = 'fe000000-0000-0000-0000-000000000000'`);
});
await check("teacher deletes an ACTIVE session: allowed, voice rows kept (ids emptied)", async () => {
  await as(A, "authenticated", `update sessions set status = 'paused' where id = '${L}'`);
  const d = await as(A, "authenticated", `delete from sessions where id = '${L}' returning id`);
  eq(d.rows.length, 1, "deleted");
  const r = await as(null, null, `select count(*)::int as n, count(session_id)::int as s, count(session_word_id)::int as w
    from word_attempts where id::text like 'fa40000%'`);
  eq(r.rows, [{ n: 6, s: 0, w: 0 }], "rows kept, ids emptied");
  await as(null, null, `delete from word_attempts where id::text like 'fa40000%'`);
});

// ── 23 reviewed_at + speech_grading_agreement ────────────────────────────────
await check("reviewed_at: only a finished session can be marked reviewed; the teacher sets it", async () => {
  await expectError(as(A, "authenticated", `update sessions set reviewed_at = now() where id = '5a000000-0000-0000-0000-000000000000'`),
    /sessions_reviewed_only_finished/); // 5a is in_progress
  const S = "5f500000-0000-0000-0000-000000000000";
  await as(null, null, `insert into sessions (id, teacher_id, name, status) values ('${S}', '${A}', 'Rev', 'finished')`);
  const r = await as(A, "authenticated", `update sessions set reviewed_at = now() where id = '${S}' returning reviewed_at is not null as ok`);
  eq(r.rows, [{ ok: true }], "teacher set it");
  const b = await as(B, "authenticated", `update sessions set reviewed_at = null where id = '${S}' returning id`);
  eq(b.rows.length, 0, "another teacher can't");
});
await check("speech_grading_agreement: admin only", async () => {
  await expectError(as(A, "authenticated", `select * from speech_grading_agreement()`), /Only an admin/);
  await expectError(as(null, "anon", `select * from speech_grading_agreement()`), /permission denied/);
});
await check("speech_grading_agreement: counts voice answers of reviewed sessions only", async () => {
  const S = "5f500000-0000-0000-0000-000000000000";   // finished + reviewed
  const U = "5f600000-0000-0000-0000-000000000000";   // finished, NOT reviewed
  await as(null, null, `insert into sessions (id, teacher_id, name, status) values ('${U}', '${A}', 'Unrev', 'finished')`);
  const W = (n) => `1f50000${n}-0000-0000-0000-000000000000`;
  for (let n = 1; n <= 7; n++) {
    await as(null, null, `insert into session_words (id, session_id, word, order_index) values ('${W(n)}', '${n === 7 ? U : S}', 'W${n}', ${n})`);
  }
  // device rows (service role): 1 correct, 2 wrong, 3 review, 4 correct, 5 wrong, 6 missed, 7 correct in the unreviewed session
  await as(null, "service_role", `insert into word_attempts (student_id, session_id, session_word_id, word, is_correct, needs_review, graded_by) values
    ('${ANA}', '${S}', '${W(1)}', 'W1', true,  false, 'auto'),
    ('${ANA}', '${S}', '${W(2)}', 'W2', false, false, 'auto'),
    ('${ANA}', '${S}', '${W(3)}', 'W3', true,  true,  'auto'),
    ('${ANA}', '${S}', '${W(4)}', 'W4', true,  false, 'auto'),
    ('${ANA}', '${S}', '${W(5)}', 'W5', false, false, 'auto'),
    ('${ANA}', '${S}', '${W(6)}', 'W6', false, false, 'missed'),
    ('${ANA}', '${U}', '${W(7)}', 'W7', true,  false, 'auto')`);
  // teacher re-grades after the end: W4 correct → wrong (disagree), W5 wrong → wrong + reviewed flag stays
  // (same result = agree), W6 missed → correct (not a voice answer)
  await as(A, "authenticated", `update word_attempts set is_correct = false, graded_by = 'teacher' where session_word_id = '${W(4)}'`);
  await as(A, "authenticated", `update word_attempts set is_correct = false, needs_review = false, graded_by = 'teacher' where session_word_id = '${W(5)}'`);
  await as(A, "authenticated", `update word_attempts set is_correct = true, graded_by = 'teacher' where session_word_id = '${W(6)}'`);
  const r = await as(D, "authenticated", `select * from speech_grading_agreement()`);
  // reviewed sessions: S only. voice: W1 W2 W4 W5 (W3 still review, W6 missed, W7 unreviewed) → 4, agreed W1 W2 W5 → 3
  eq(r.rows, [{ reviewed_sessions: 1, voice_answers: 4, agreed: 3, still_review: 1 }], "totals");
  await as(null, null, `delete from sessions where id in ('${S}', '${U}')`);
  await as(null, null, `delete from word_attempts where session_id is null and student_id = '${ANA}' and word like 'W_'`);
});

// ── 25 private activities, sharing, re-run ───────────────────────────────────
const TB = "ac700000-0000-0000-0000-000000000000"; // B's private activity
await check("25: B's private published activity: only B and admins see it; A can't start or duplicate it; B can run it", async () => {
  await as(B, "authenticated", `insert into activities (id, name) values ('${TB}', 'Mine')`);
  await as(B, "authenticated", `insert into activity_words (activity_id, position, word) values ('${TB}', 0, 'AB'), ('${TB}', 1, 'CD')`);
  await as(B, "authenticated", `update activities set status = 'published' where id = '${TB}'`);
  eq([await visible(B, TB), await visible(A, TB), await visible(D, TB)], [[1, 2], [0, 0], [1, 2]], "B / A / admin see");
  const SA2 = "5f700000-0000-0000-0000-000000000000", SB2 = "5f800000-0000-0000-0000-000000000000";
  await as(null, null, `insert into sessions (id, teacher_id, name) values ('${SA2}', '${A}', 'a'), ('${SB2}', '${B}', 'b')`);
  await expectError(startAct(A, SA2, TB), /Only a published activity/);
  await expectError(as(A, "authenticated", `select duplicate_activity('${TB}')`), /No such activity/);
  eq((await startAct(B, SB2, TB)).rows, [{ n: 2 }], "B's start");
  const s = await as(null, null, `select activity_author from sessions where id = '${SB2}'`);
  eq(s.rows, [{ activity_author: null }], "author (B has no name)");
  await as(null, null, `delete from sessions where id in ('${SA2}', '${SB2}')`);
});
await check("25: another teacher can't edit, add words to, or delete a teacher's draft, or move a word into it", async () => {
  const DR = "ac710000-0000-0000-0000-000000000000";
  await as(B, "authenticated", `insert into activities (id, name) values ('${DR}', 'Draft')`);
  await as(B, "authenticated", `insert into activity_words (activity_id, position, word) values ('${DR}', 0, 'EF')`);
  const u = await as(A, "authenticated", `update activities set name = 'Hacked' where id = '${DR}' returning id`);
  const uw = await as(A, "authenticated", `update activity_words set word = 'ZZ' where activity_id = '${DR}' returning id`);
  const dw = await as(A, "authenticated", `delete from activity_words where activity_id = '${DR}' returning id`);
  const d = await as(A, "authenticated", `delete from activities where id = '${DR}' returning id`);
  eq([u.rows.length, uw.rows.length, dw.rows.length, d.rows.length], [0, 0, 0, 0], "rows changed");
  await expectError(as(A, "authenticated", `insert into activity_words (activity_id, position, word) values ('${DR}', 5, 'GH')`), /row-level security/);
  await as(null, null, `delete from activities where id = '${DR}'`);
});
await check("25: un-sharing: other teachers can't start it any more; their earlier sessions keep their words", async () => {
  const SB = "5f810000-0000-0000-0000-000000000000", SB3 = "5f820000-0000-0000-0000-000000000000";
  await as(null, null, `insert into sessions (id, teacher_id, name) values ('${SB}', '${B}', 'b1'), ('${SB3}', '${B}', 'b2')`);
  eq((await startAct(B, SB, ACT)).rows, [{ n: 3 }], "B runs the shared one");
  await as(A, "authenticated", `update activities set shared = false where id = '${ACT}'`);
  await expectError(startAct(B, SB3, ACT), /Only a published activity/);
  eq((await sessionWords(SB)).rows.length, 3, "B's earlier session");
  const s = await as(null, null, `select activity_id, activity_name, activity_author from sessions where id = '${SB}'`);
  eq(s.rows, [{ activity_id: ACT, activity_name: "Animals", activity_author: "Alice" }], "session kept");
  await as(A, "authenticated", `update activities set shared = true where id = '${ACT}'`);
  await as(null, null, `delete from sessions where id in ('${SB}', '${SB3}')`);
});
await check("25 + 26: both migrations run again without changing anything", async () => {
  await db.exec(readFileSync(join(migDir, "20261112120100_teacher_owned_activities.sql"), "utf8"));
  await db.exec(readFileSync(join(migDir, "20261112120200_maintenance_mode.sql"), "utf8"));
  const r = await as(null, null, `select name, shared, author_name from activities where id in ('${ACT}', '${TB}') order by name`);
  eq(r.rows, [{ name: "Animals", shared: true, author_name: "Alice" }, { name: "Mine", shared: false, author_name: null }], "kept");
  const p = await as(null, null, `select count(*)::int as n from pg_policies where tablename in ('activities', 'activity_words')`);
  eq(p.rows, [{ n: 10 }], "policies");
  const a = await as(null, null, `select count(*)::int as n, bool_or(maintenance) as on from app_settings`);
  eq(a.rows, [{ n: 1, on: false }], "app_settings");
  // start_activity_session still has the maintenance check (26 runs after 25)
  const f = await as(null, null, `select prosrc like '%maintenance_blocks_me%' as ok from pg_proc where proname = 'start_activity_session'`);
  eq(f.rows, [{ ok: true }], "function");
});

// ── 26 maintenance mode ──────────────────────────────────────────────────────
const RUN = "5fa00000-0000-0000-0000-000000000000", PEND = "5fb00000-0000-0000-0000-000000000000";
const RUNW = "1fa00000-0000-0000-0000-000000000000";
const DRAFT = "ac900000-0000-0000-0000-000000000000";
const expectDT002 = async (p) => {
  try { await p; } catch (e) {
    if (e.code === "DT002" && /Maintenance mode is on/.test(e.message)) return;
    throw new Error(`wrong error: ${e.code} ${e.message}`);
  }
  throw new Error("expected DT002, got none");
};
await check("26: app_settings: signed-in users read the one row; only an admin changes it; anon nothing", async () => {
  eq((await as(A, "authenticated", `select maintenance from app_settings`)).rows, [{ maintenance: false }], "teacher reads");
  eq((await as(A, "authenticated", `update app_settings set maintenance = true returning id`)).rows.length, 0, "teacher update");
  await expectError(as(A, "authenticated", `insert into app_settings (id) values (true)`), /permission denied/);
  await expectError(as(A, "authenticated", `delete from app_settings`), /permission denied/);
  await expectError(as(null, "anon", `select * from app_settings`), /permission denied/);
  await expectError(as(null, null, `insert into app_settings (id) values (false)`), /app_settings_single_row/);
});
await check("26: setup before it's on: A's draft, a pending and a running session", async () => {
  await as(A, "authenticated", `insert into activities (id, name) values ('${DRAFT}', 'Maint draft')`);
  await as(null, null, `insert into sessions (id, teacher_id, name, status) values ('${PEND}', '${A}', 'pend', 'pending'), ('${RUN}', '${A}', 'run', 'in_progress')`);
  await as(null, null, `insert into session_words (id, session_id, word, order_index) values ('${RUNW}', '${RUN}', 'HAT', 0)`);
  await as(null, "service_role", `insert into word_attempts (student_id, session_id, session_word_id, word, is_correct, graded_by, tries)
    values ('${ANA}', '${RUN}', '${RUNW}', 'HAT', false, 'missed', 0)`);
});
await check("26: an admin turns it on: started_at / set_by set by the database, message trimmed, maintenance_on logged", async () => {
  const r = await as(D, "authenticated", `update app_settings set maintenance = true, maintenance_message = '  Back at 3  ',
    maintenance_set_by = '${A}', maintenance_started_at = '2000-01-01' returning maintenance_set_by, maintenance_message,
    maintenance_started_at > now() - interval '1 minute' as recent`);
  eq(r.rows, [{ maintenance_set_by: D, maintenance_message: "Back at 3", recent: true }], "row");
  const l = await as(null, null, `select level, source, event, message, user_id from system_logs where event like 'maintenance%'`);
  eq(l.rows, [{ level: "warn", source: "server", event: "maintenance_on", message: "Maintenance mode turned on: Back at 3", user_id: D }], "log");
  eq((await as(A, "authenticated", `select maintenance_on() as on, maintenance_blocks_me() as me`)).rows, [{ on: true, me: true }], "teacher");
  eq((await as(D, "authenticated", `select maintenance_blocks_me() as me`)).rows, [{ me: false }], "admin");
});
await check("26: teacher refused (DT002): create / start a session, start an activity", async () => {
  await expectDT002(as(A, "authenticated", `insert into sessions (teacher_id, name) values ('${A}', 'x')`));
  await expectDT002(as(A, "authenticated", `update sessions set status = 'in_progress', started_at = now() where id = '${PEND}'`));
  await expectDT002(as(A, "authenticated", `update sessions set status = 'paused' where id = '${PEND}'`));
  await expectDT002(startAct(A, PEND, ACT));
});
await check("26: teacher refused (DT002): create, edit, publish, share, delete, duplicate activities; any word change", async () => {
  await expectDT002(as(A, "authenticated", `insert into activities (name) values ('x')`));
  await expectDT002(as(A, "authenticated", `update activities set description = 'x' where id = '${DRAFT}'`));
  await expectDT002(as(A, "authenticated", `update activities set status = 'published' where id = '${DRAFT}'`));
  await expectDT002(as(A, "authenticated", `update activities set shared = false where id = '${ACT}'`));
  await expectDT002(as(A, "authenticated", `delete from activities where id = '${DRAFT}'`));
  await expectDT002(as(B, "authenticated", `select duplicate_activity('${ACT}')`));
  await expectDT002(as(A, "authenticated", `insert into activity_words (activity_id, position, word) values ('${DRAFT}', 0, 'HI')`));
});
await check("26: teacher can still read everything, and a started session carries on", async () => {
  eq((await visible(A, ACT))[0], 1, "reads activities");
  await as(A, "authenticated", `update sessions set current_index = 1 where id = '${RUN}'`);       // Next
  await as(A, "authenticated", `update sessions set status = 'paused' where id = '${RUN}'`);       // Pause
  await as(A, "authenticated", `update sessions set status = 'in_progress' where id = '${RUN}'`);  // Resume
  await as(A, "authenticated", `insert into session_words (session_id, word, order_index) values ('${RUN}', 'MAP', 1)`); // Live word
  eq((await as(A, "authenticated", `update word_attempts set is_correct = true, needs_review = false, graded_by = 'teacher'
    where session_word_id = '${RUNW}' returning id`)).rows.length, 1, "grade");
  await as(A, "authenticated", `update sessions set status = 'finished', finished_at = now() where id = '${RUN}'`); // Finish
  await as(A, "authenticated", `update sessions set reviewed_at = now() where id = '${RUN}'`);     // Done reviewing
  eq((await as(null, null, `select status from sessions where id = '${RUN}'`)).rows, [{ status: "finished" }], "finished");
});
await check("26: not blocked: the device (service role), the admin, the SQL editor", async () => {
  await as(null, "service_role", `insert into answer_attempts (session_word_id, student_id, attempt_no, result) values ('${RUNW}', '${ANA}', 1, 'wrong')`);
  await as(D, "authenticated", `update activities set status = 'hidden' where id = '${ACT}'`);
  await as(D, "authenticated", `update activities set status = 'published' where id = '${ACT}'`);
  await as(null, null, `update activities set description = 'by hand' where id = '${DRAFT}'`);
});
await check("26: an admin turns it off: maintenance_off logged, started_at cleared, set_by = who turned it off; teacher unblocked", async () => {
  const r = await as(D, "authenticated", `update app_settings set maintenance = false returning maintenance_started_at, maintenance_set_by, maintenance_message`);
  eq(r.rows, [{ maintenance_started_at: null, maintenance_set_by: D, maintenance_message: "Back at 3" }], "row");
  const l = await as(null, null, `select event, message from system_logs where event = 'maintenance_off'`);
  eq(l.rows, [{ event: "maintenance_off", message: "Maintenance mode turned off" }], "log");
  await as(A, "authenticated", `update sessions set status = 'in_progress', started_at = now() where id = '${PEND}'`);
  await as(A, "authenticated", `delete from activities where id = '${DRAFT}'`);
  await as(null, null, `delete from sessions where id in ('${RUN}', '${PEND}')`);
});
await check("26: changing only the message logs nothing; the SQL editor can switch it off in an emergency", async () => {
  await as(D, "authenticated", `update app_settings set maintenance = true`);
  await as(D, "authenticated", `update app_settings set maintenance_message = 'New text'`);
  await as(null, null, `update app_settings set maintenance = false`);
  const l = await as(null, null, `select event, user_id from system_logs where event like 'maintenance%' order by created_at, event`);
  eq(l.rows.map((x) => x.event).sort(), ["maintenance_off", "maintenance_off", "maintenance_on", "maintenance_on"], "logs");
  eq((await as(null, null, `select maintenance, maintenance_set_by from app_settings`)).rows, [{ maintenance: false, maintenance_set_by: null }], "off");
});

// ── 27 answer_attempts.device_id / late ──────────────────────────────────────
{
  const S27 = "52700000-0000-0000-0000-000000000000", W27 = "12700000-0000-0000-0000-000000000000";
  const ANA27 = "a1000000-0000-0000-0000-000000000000", DEV1 = "de100000-0000-0000-0000-000000000000", DEV3 = "de300000-0000-0000-0000-000000000000";
  const mig27 = readdirSync(migDir).find((f) => f.includes("answer_attempts_device_late"));
  await check("27: setup: a session word, 3 tries, 2 matching answer_graded logs (+1 with a bad try number)", async () => {
    await as(null, null, `insert into sessions (id, teacher_id, status) values ('${S27}', '${A}', 'finished')`);
    await as(null, null, `insert into session_words (id, session_id, word, order_index) values ('${W27}', '${S27}', 'CAT', 0)`);
    await as(null, "service_role", `insert into answer_attempts (session_word_id, student_id, attempt_no, result) values
      ('${W27}', '${ANA27}', 1, 'wrong'), ('${W27}', '${ANA27}', 2, 'review'), ('${W27}', '${ANA27}', 3, 'correct')`);
    await as(null, null, `insert into system_logs (source, event, device_id, meta) values
      ('edge', 'answer_graded', '${DEV1}', '{"session_word_id":"${W27}","student_id":"${ANA27}","attempt_no":1,"late":false}'),
      ('edge', 'answer_graded', '${DEV3}', '{"session_word_id":"${W27}","student_id":"${ANA27}","attempt_no":2,"late":true}'),
      ('edge', 'answer_graded', '${DEV1}', '{"session_word_id":"${W27}","student_id":"${ANA27}","attempt_no":"x"}')`);
  });
  await check("27: backfill fills device_id / late from the logs, only where empty; runs again without changes", async () => {
    await db.exec(readFileSync(join(migDir, mig27), "utf8"));
    await db.exec(readFileSync(join(migDir, mig27), "utf8"));
    const r = await as(null, null, `select attempt_no, device_id, late from answer_attempts where session_word_id = '${W27}' order by attempt_no`);
    eq(r.rows, [
      { attempt_no: 1, device_id: DEV1, late: false },
      { attempt_no: 2, device_id: DEV3, late: true },
      { attempt_no: 3, device_id: null, late: null },
    ], "tries");
  });
  await check("27: grade-answer (service role) writes both; teachers still only read", async () => {
    await as(null, "service_role", `insert into answer_attempts (session_word_id, student_id, attempt_no, result, device_id, late)
      values ('${W27}', '${ANA27}', 4, 'correct', '${DEV1}', false)`);
    eq((await as(A, "authenticated", `select count(*)::int as n from answer_attempts where session_word_id = '${W27}' and device_id is not null`)).rows, [{ n: 3 }], "teacher reads");
    await expectError(as(A, "authenticated", `update answer_attempts set late = true where session_word_id = '${W27}'`), /permission denied/);
  });
  await check("27: removing a device keeps the try (device_id set to null)", async () => {
    await as(null, null, `update devices set paired_student_id = null where id = '${DEV3}'`);
    await as(null, null, `delete from devices where id = '${DEV3}'`);
    const r = await as(null, null, `select device_id, late from answer_attempts where session_word_id = '${W27}' and attempt_no = 2`);
    eq(r.rows, [{ device_id: null, late: true }], "try 2");
    await as(null, null, `delete from sessions where id = '${S27}'`);
  });
}

// ── 28 profiles.pending_approval (teacher self-registration) ────────────────
{
  const SELF = "5e1f0000-0000-0000-0000-000000000000", SELF2 = "5e1f0000-0000-0000-0000-000000000002";
  const ADDED = "add00000-0000-0000-0000-000000000000";
  const mig28 = readdirSync(migDir).find((f) => f.includes("profiles_pending_approval"));
  await check("28: existing profiles are not pending (column default false, not null)", async () => {
    const r = await as(null, null, `select count(*)::int as n, count(*) filter (where pending_approval)::int as p from profiles`);
    eq(r.rows[0].p, 0, "pending");
    await expectError(as(null, null, `update profiles set pending_approval = null where id = '${A}'`), /null value/);
  });
  await check("28: register-teacher's user (app_metadata dots_signup=self) starts teacher / inactive / pending, whatever the metadata says", async () => {
    await as(null, null, `insert into auth.users (id, email, raw_user_meta_data, raw_app_meta_data) values
      ('${SELF}', 'self@x', '{"role":"admin","full_name":"Self Signup","is_active":true,"pending_approval":false}', '{"dots_signup":"self"}')`);
    const r = await as(null, null, `select role, is_active, pending_approval, full_name from profiles where id = '${SELF}'`);
    eq(r.rows, [{ role: "teacher", is_active: false, pending_approval: true, full_name: "Self Signup" }], "profile");
  });
  await check("28: the function's upsert can't turn a sign-up into an admin by inserting the profile itself", async () => {
    await as(null, null, `insert into auth.users (id, email, raw_app_meta_data) values ('${SELF2}', 'self2@x', '{"dots_signup":"self"}')`);
    await as(null, null, `delete from profiles where id = '${SELF2}'`); // as if handle_new_user hadn't made it
    await as(null, "service_role", `insert into profiles (id, email, role, is_active, pending_approval) values ('${SELF2}', 'self2@x', 'admin', true, false)`);
    const r = await as(null, null, `select role, is_active, pending_approval from profiles where id = '${SELF2}'`);
    eq(r.rows, [{ role: "teacher", is_active: false, pending_approval: true }], "profile");
  });
  await check("28: Add Teacher (no dots_signup) is not pending and stays active", async () => {
    await as(null, null, `insert into auth.users (id, email, raw_user_meta_data) values ('${ADDED}', 'added@x', '{"full_name":"Added"}')`);
    eq((await as(null, null, `select role, is_active, pending_approval from profiles where id = '${ADDED}'`)).rows,
      [{ role: "teacher", is_active: true, pending_approval: false }], "profile");
  });
  await check("28: a teacher can't clear (or set) their own pending_approval; other columns still editable", async () => {
    await expectError(as(SELF, "authenticated", `update profiles set pending_approval = false where id = '${SELF}'`), /Only an admin|row-level security/);
    await expectError(as(A, "authenticated", `update profiles set pending_approval = true where id = '${A}'`), /Only an admin can change approval status/);
    eq((await as(A, "authenticated", `update profiles set full_name = 'Alice B' where id = '${A}' returning pending_approval`)).rows,
      [{ pending_approval: false }], "own name");
  });
  await check("28: approving: service role (set-teacher-active) and an admin can; deactivating leaves it alone", async () => {
    await as(null, "service_role", `update profiles set is_active = true, pending_approval = false where id = '${SELF}'`);
    eq((await as(null, null, `select is_active, pending_approval from profiles where id = '${SELF}'`)).rows, [{ is_active: true, pending_approval: false }], "approved");
    await as(null, "service_role", `update profiles set is_active = false where id = '${SELF}'`);
    eq((await as(null, null, `select is_active, pending_approval from profiles where id = '${SELF}'`)).rows, [{ is_active: false, pending_approval: false }], "deactivated");
    eq((await as(D, "authenticated", `update profiles set pending_approval = false where id = '${SELF2}' returning pending_approval`)).rows,
      [{ pending_approval: false }], "admin");
  });
  await check("28: anon can't read or change it", async () => {
    eq((await as(null, "anon", `select pending_approval from profiles`)).rows.length, 0, "anon reads");
    eq((await as(null, "anon", `update profiles set pending_approval = false returning id`)).rows.length, 0, "anon updates");
  });
  await check("28: runs again without changing anything", async () => {
    await db.exec(readFileSync(join(migDir, mig28), "utf8"));
    eq((await as(null, null, `select pending_approval from profiles where id = '${SELF}'`)).rows, [{ pending_approval: false }], "kept");
    await as(null, null, `delete from profiles where id in ('${SELF}', '${SELF2}', '${ADDED}')`);
    await as(null, null, `delete from auth.users where id in ('${SELF}', '${SELF2}', '${ADDED}')`);
  });
}

// ── 29 Shared Word Bank: active teachers + admins read every word ───────────
{
  const WA = "a0d00000-0000-0000-0000-000000000000"; // Teacher A's word
  const WB = "b0d00000-0000-0000-0000-000000000000"; // Teacher B's word
  const PEND = "9e4d0000-0000-0000-0000-000000000000"; // a teacher waiting for approval
  const mig29 = readdirSync(migDir).find((f) => f.includes("word_library_shared_read"));
  const words = async (user) =>
    (await as(user, "authenticated", `select word from word_library where id in ('${WA}', '${WB}') order by word`)).rows.map((r) => r.word);
  await check("29: setup: one word each for A and B, a pending teacher", async () => {
    await as(null, null, `insert into word_library (id, teacher_id, word) values ('${WA}', '${A}', 'APPLE29'), ('${WB}', '${B}', 'BANANA29')`);
    await as(null, null, `insert into profiles (id, email, role, is_active, pending_approval) values ('${PEND}', 'p29@x', 'teacher', false, true)`);
  });
  await check("29: the 4 old word_library policies are unchanged, 1 new select policy", async () => {
    const r = await as(null, null, `select policyname, cmd from pg_policies where tablename = 'word_library' order by cmd, policyname`);
    eq(r.rows, [
      { policyname: "Teachers can delete own words", cmd: "DELETE" },
      { policyname: "Teachers can insert own words", cmd: "INSERT" },
      { policyname: "Teachers and admins can read all words", cmd: "SELECT" },
      { policyname: "Teachers can read own and shared words", cmd: "SELECT" },
      { policyname: "Teachers can update own words", cmd: "UPDATE" },
    ], "policies");
  });
  await check("29: teacher B sees A's word (and A sees B's); the admin sees both", async () => {
    eq(await words(B), ["APPLE29", "BANANA29"], "B");
    eq(await words(A), ["APPLE29", "BANANA29"], "A");
    eq(await words(D), ["APPLE29", "BANANA29"], "admin");
  });
  await check("29: B can't change or delete A's word (0 rows), and can't add a word as A", async () => {
    eq((await as(B, "authenticated", `update word_library set word = 'HACKED' where id = '${WA}' returning id`)).rows.length, 0, "update");
    eq((await as(B, "authenticated", `delete from word_library where id = '${WA}' returning id`)).rows.length, 0, "delete");
    await expectError(as(B, "authenticated", `insert into word_library (teacher_id, word) values ('${A}', 'FAKE')`), /row-level security/);
    eq((await as(null, null, `select word from word_library where id = '${WA}'`)).rows, [{ word: "APPLE29" }], "A's word kept");
  });
  await check("29: owners still edit / delete their own words", async () => {
    eq((await as(B, "authenticated", `update word_library set difficulty = 'easy' where id = '${WB}' returning id`)).rows.length, 1, "update own");
  });
  await check("29: a deactivated or pending teacher only reads their own + teacher_id null words; anon nothing", async () => {
    await as(null, null, `update profiles set is_active = false where id = '${B}'`);
    eq(await words(B), ["BANANA29"], "deactivated B");
    await as(null, null, `update profiles set is_active = true where id = '${B}'`);
    eq(await words(PEND), [], "pending");
    eq((await as(PEND, "authenticated", `select count(*)::int as n from word_library where teacher_id is null`)).rows[0].n > 0, true, "null-owner words still readable");
    eq((await as(null, "anon", `select count(*)::int as n from word_library`)).rows, [{ n: 0 }], "anon");
  });
  await check("29: runs again without changing anything", async () => {
    await db.exec(readFileSync(join(migDir, mig29), "utf8"));
    eq((await as(null, null, `select count(*)::int as n from pg_policies where tablename = 'word_library'`)).rows, [{ n: 5 }], "policies");
    await as(null, null, `delete from word_library where id in ('${WA}', '${WB}')`);
    await as(null, null, `delete from profiles where id = '${PEND}'`);
  });
}

// ── 30 answer timing, button counts, clock syncs, latency tests ─────────────
{
  const S30A = "30a00000-0000-0000-0000-000000000000", S30B = "30b00000-0000-0000-0000-000000000000";
  const W30A = "30a10000-0000-0000-0000-000000000000", W30B = "30b10000-0000-0000-0000-000000000000";
  const PA = "30aa0000-0000-0000-0000-000000000000", PB = "30bb0000-0000-0000-0000-000000000000";
  const ANA = "a1000000-0000-0000-0000-000000000000", BEA = "b1000000-0000-0000-0000-000000000000";
  const DEV1 = "de100000-0000-0000-0000-000000000000", DEV2 = "de200000-0000-0000-0000-000000000000";
  const DEV3 = "de300030-0000-0000-0000-000000000000"; // its own free device (DOTS-0030)
  const CMD = "30cc0000-0000-0000-0000-000000000000";
  const C30 = "30c50000-0000-0000-0000-000000000000"; // a learner of A, for the restore test
  const mig30 = readdirSync(migDir).find((f) => f.includes("answer_timing"));
  const T = (ms) => `to_timestamp(${ms} / 1000.0)`;
  const base = Date.now() - 60000;
  const denied = /permission denied|row-level security/;

  await check("30: setup: a session + word + timing row for A and for B, a timed command", async () => {
    await as(null, null, `insert into devices (id, device_code, status) values ('${DEV3}', 'DOTS-0030', 'offline')`);
    await as(null, null, `insert into sessions (id, teacher_id, name, status) values
      ('${S30A}', '${A}', 's30a', 'in_progress'), ('${S30B}', '${B}', 's30b', 'in_progress')`);
    await as(null, null, `insert into session_words (id, session_id, word, order_index) values
      ('${W30A}', '${S30A}', 'CAT', 0), ('${W30B}', '${S30B}', 'BEE', 0)`);
    // T1 … T11 a known number of ms apart
    await as(null, null, `insert into answer_timings (press_id, session_id, session_word_id, student_id, device_id,
        press_at, press_event_received_at, release_at, upload_done_at, function_received_at, audio_received_at,
        stt_started_at, stt_finished_at, result_saved_at, app_press_seen_at, app_result_seen_at, device_result_at, result)
      values ('${PA}', '${S30A}', '${W30A}', '${ANA}', '${DEV1}',
        ${T(base)}, ${T(base + 300)}, ${T(base + 2000)}, ${T(base + 2100)}, ${T(base + 250)}, ${T(base + 2150)},
        ${T(base + 2200)}, ${T(base + 2840)}, ${T(base + 2900)}, null, null, ${T(base + 3300)}, 'correct'),
      ('${PB}', '${S30B}', '${W30B}', '${BEA}', '${DEV2}', ${T(base)}, null, null, null, null, null, null, null, null, null, null, null, 'wrong')`);
    await as(null, null, `insert into word_button_counts (session_id, session_word_id, student_id, device_id, next_presses, back_presses)
      values ('${S30A}', '${W30A}', '${ANA}', '${DEV1}', 4, 2), ('${S30B}', '${W30B}', '${BEA}', '${DEV2}', 1, 0)`);
    await as(null, null, `insert into device_commands (id, device_id, session_id, command_type, payload, created_at,
        app_sent_at, device_received_at, displayed_at)
      values ('${CMD}', '${DEV1}', '${S30A}', 'display_chunk', '{"word":"CAT","chunk":"CAT","chunk_index":0}', ${T(base + 100)},
        ${T(base)}, ${T(base + 250)}, ${T(base + 412)})`);
  });

  await check("30: new columns: sessions.is_test false for every existing row, device_commands timing columns null", async () => {
    eq((await as(null, null, `select count(*)::int as n from sessions where is_test`)).rows, [{ n: 0 }], "is_test");
    eq((await as(null, null, `select count(*)::int as n from device_commands where id <> '${CMD}' and displayed_at is not null`)).rows, [{ n: 0 }], "cmd");
  });

  await check("30: answer_timing_metrics computes every duration", async () => {
    const r = (await as(A, "authenticated", `select * from answer_timing_metrics where press_id = '${PA}'`)).rows[0];
    const got = {};
    for (const k of ["press_to_feedback_ms", "recording_ms", "upload_tail_ms", "answer_to_verdict_device_ms", "backend_ms",
      "function_total_ms", "stt_ms", "press_to_server_ms", "word_length", "is_test"]) got[k] = typeof r[k] === "bigint" ? Number(r[k]) : r[k];
    eq(got, { press_to_feedback_ms: 3300, recording_ms: 2000, upload_tail_ms: 100, answer_to_verdict_device_ms: 1300,
      backend_ms: 750, function_total_ms: 2650, stt_ms: 640, press_to_server_ms: 300, word_length: 3, is_test: false }, "metrics");
  });

  await check("30: command_latency_metrics: C4−C1 412, C3−C2 150, C4−C2 312, C4−C3 162, C2−C1 100", async () => {
    const r = (await as(A, "authenticated", `select word_to_dots_ms, command_delivery_ms, send_to_dots_ms, dots_raise_ms, app_to_server_ms
      from command_latency_metrics where command_id = '${CMD}'`)).rows[0];
    eq(Object.values(r).map(Number), [412, 150, 312, 162, 100], "metrics");
  });

  await check("30: teacher A reads only A's rows (tables and views); B only B's; the admin both", async () => {
    const q = (u, t) => as(u, "authenticated", `select count(*)::int as n from ${t} where session_id in ('${S30A}', '${S30B}')`).then((r) => r.rows[0].n);
    for (const t of ["answer_timings", "word_button_counts", "answer_timing_metrics"]) {
      eq([await q(A, t), await q(B, t), await q(D, t)], [1, 1, 2], t);
    }
    eq((await as(B, "authenticated", `select count(*)::int as n from answer_timings where press_id = '${PA}'`)).rows, [{ n: 0 }], "B can't see A's press");
  });

  await check("30: anon can't read the new tables or views", async () => {
    for (const t of ["answer_timings", "word_button_counts", "device_clock_syncs", "latency_test_runs", "answer_timing_metrics", "command_latency_metrics"]) {
      await expectError(as(null, "anon", `select * from ${t}`), /permission denied/);
    }
  });

  await check("30: anon and teachers can't insert / update / delete the new tables", async () => {
    for (const role of ["anon", "authenticated"]) {
      const u = role === "anon" ? null : A;
      await expectError(as(u, role, `insert into answer_timings (press_id, session_id) values (gen_random_uuid(), '${S30A}')`), denied);
      await expectError(as(u, role, `update answer_timings set result = 'wrong' where press_id = '${PA}'`), denied);
      await expectError(as(u, role, `delete from answer_timings where press_id = '${PA}'`), denied);
      await expectError(as(u, role, `insert into word_button_counts (session_id, session_word_id, student_id) values ('${S30A}', '${W30A}', '${ANA}')`), denied);
      await expectError(as(u, role, `update word_button_counts set next_presses = 99`), denied);
      await expectError(as(u, role, `insert into device_clock_syncs (device_id, t0_client, t1_server, t2_server, t3_client) values ('${DEV1}', now(), now(), now(), now())`), denied);
      await expectError(as(u, role, `insert into latency_test_runs (session_id) values ('${S30A}')`), denied);
    }
    await expectError(as(D, "authenticated", `update answer_timings set result = 'wrong'`), denied); // admins read only
    eq((await as(null, null, `select result from answer_timings where press_id = '${PA}'`)).rows, [{ result: "correct" }], "unchanged");
  });

  await check("30: mark_timing_seen: owner sets T3 / T10 once; another teacher's press → 42501; unknown → false", async () => {
    const seen = (u, p, k, at) => as(u, "authenticated", `select public.mark_timing_seen('${p}', '${k}', ${at}) as ok`).then((r) => r.rows[0].ok);
    eq(await seen(A, PA, "press", T(base + 450)), true, "press");
    eq(await seen(A, PA, "press", T(base + 999)), false, "second press call");
    eq(await seen(A, PA, "result", T(base + 3100)), true, "result");
    await expectError(seen(B, PA, "press", "null"), /Not your session/);
    await expectError(seen(D, PA, "press", "null"), /Not your session/); // admin doesn't own it either
    eq(await seen(A, "30ff0000-0000-0000-0000-000000000000", "press", "null"), false, "unknown press");
    await expectError(seen(A, PA, "other", "null"), /kind must be/);
    await expectError(as(null, "anon", `select public.mark_timing_seen('${PA}', 'press')`), /permission denied/);
    const r = (await as(A, "authenticated", `select press_to_dashboard_ms, result_to_dashboard_ms, answer_to_verdict_app_ms, press_to_verdict_app_ms
      from answer_timing_metrics where press_id = '${PA}'`)).rows[0];
    eq(Object.values(r).map(Number), [450, 200, 1100, 3100], "T3−T1, T10−T9, T10−T4, T10−T1");
  });

  await check("30: clock syncs: server_time(), record_phone_clock_sync, device sync; corrected metrics use them", async () => {
    const st = (await as(A, "authenticated", `select public.server_time() as t`)).rows[0].t;
    if (!(st.t2 >= st.t1 && Math.abs(st.t1 - Date.now()) < 60000)) throw new Error("server_time " + JSON.stringify(st));
    await expectError(as(null, "anon", `select public.server_time()`), /permission denied/);
    const b = base; // phone: offset ((100)+(80))/2 = 90, rtt 30 − 10 = 20
    await as(A, "authenticated", `select public.record_phone_clock_sync(${b}, ${b + 100}, ${b + 110}, ${b + 30}, '${S30A}')`);
    await expectError(as(B, "authenticated", `select public.record_phone_clock_sync(${b}, ${b + 100}, ${b + 110}, ${b + 30}, '${S30A}')`), /Not your session/);
    await expectError(as(A, "authenticated", `select public.record_phone_clock_sync(0, ${b + 100}, ${b + 110}, 30)`), /out of range/);
    // device: offset ((−40)+(−140))/2 = −90 (device 90 ms ahead), rtt 120 − 20 = 100
    await as(null, null, `insert into device_clock_syncs (source, device_id, t0_client, t1_server, t2_server, t3_client)
      values ('device', '${DEV1}', ${T(b + 40)}, ${T(b)}, ${T(b + 20)}, ${T(b + 160)})`);
    eq((await as(A, "authenticated", `select offset_ms, rtt_ms from device_clock_syncs where user_id = '${A}'`)).rows, [{ offset_ms: 90, rtt_ms: 20 }], "phone row");
    eq((await as(A, "authenticated", `select count(*)::int as n from device_clock_syncs where source = 'device'`)).rows, [{ n: 0 }], "teacher doesn't read device syncs");
    const r = (await as(A, "authenticated", `select device_clock_offset_ms, device_clock_error_ms, phone_clock_offset_ms, phone_clock_error_ms,
        press_to_dashboard_corrected_ms, answer_to_verdict_app_corrected_ms, press_to_server_corrected_ms, result_to_dashboard_corrected_ms
      from answer_timing_metrics where press_id = '${PA}'`)).rows[0];
    // 450 + 90 + 90, 1100 + 90 + 90, 300 + 90, 200 + 90
    eq(Object.values(r).map(Number), [-90, 50, 90, 10, 630, 1280, 390, 290], "corrected");
    const c = (await as(A, "authenticated", `select word_to_dots_corrected_ms, command_delivery_corrected_ms from command_latency_metrics where command_id = '${CMD}'`)).rows[0];
    eq(Object.values(c).map(Number), [232, 60], "412 − 90 − 90, 150 − 90");
  });

  await check("31: latency_device_clock: lowest rtt in ± 6 h wins over nearest; then nearest; lone slow sync still used", async () => {
    const b = base;
    const clock = async (dev, at) => (await as(null, null,
      `select offset_ms, rtt_ms from public.latency_device_clock('${dev}', ${T(at)})`)).rows;
    // DEV1 already has the b sync above (offset −90, rtt 100). Add a slow sync
    // (rtt 2000) right at p_at, and an equally good one (rtt 100) further away.
    const ids = (await as(null, null, `insert into device_clock_syncs (source, device_id, t0_client, t1_server, t2_server, t3_client) values
        ('device', '${DEV1}', ${T(b + 59000)}, ${T(b + 60000)}, ${T(b + 60000)}, ${T(b + 61000)}),
        ('device', '${DEV1}', ${T(b + 120000)}, ${T(b + 120050)}, ${T(b + 120050)}, ${T(b + 120100)}),
        ('device', '${DEV1}', ${T(b + 8 * 3600e3)}, ${T(b + 8 * 3600e3)}, ${T(b + 8 * 3600e3)}, ${T(b + 8 * 3600e3 + 10)}),
        ('device', '${DEV2}', ${T(b + 1000)}, ${T(b + 1500)}, ${T(b + 1500)}, ${T(b + 3000)})
      returning id`)).rows.map((r) => `'${r.id}'`).join(",");
    try {
      eq(await clock(DEV1, b + 60000), [{ offset_ms: -90, rtt_ms: 100 }], "rtt 100 beats the rtt 2000 sync at p_at");
      eq(await clock(DEV1, b + 110000), [{ offset_ms: 0, rtt_ms: 100 }], "equal rtt: the nearer one");
      eq(await clock(DEV2, b), [{ offset_ms: -500, rtt_ms: 2000 }], "only a slow sync: still used");
      eq(await clock(DEV1, b - 7 * 3600e3), [], "nothing in ± 6 h");
      // the 8 h sync (rtt 10) is outside the window of b + 60 s, so not chosen
      eq(Number((await as(A, "authenticated", `select device_clock_offset_ms from answer_timing_metrics where press_id = '${PA}'`)).rows[0].device_clock_offset_ms), -90, "view");
    } finally {
      await as(null, null, `delete from device_clock_syncs where id in (${ids})`);
    }
  });

  await check("32: latency-clips bucket: private; only an admin uploads and reads", async () => {
    eq((await as(null, null, `select public, file_size_limit from storage.buckets where id = 'latency-clips'`)).rows,
      [{ public: false, file_size_limit: 524288 }], "bucket");
    const ins = (who, role, name) => as(who, role, `insert into storage.objects (bucket_id, name) values ('latency-clips', '${name}')`);
    await ins(D, "authenticated", "t32/cat.wav");
    await expectError(ins(A, "authenticated", "t32/teacher.wav"), denied);
    await expectError(ins(null, "anon", "t32/anon.wav"), denied);
    const n = async (who, role) => (await as(who, role, `select count(*)::int as n from storage.objects where bucket_id = 'latency-clips'`)).rows[0].n;
    eq([await n(D, "authenticated"), await n(A, "authenticated"), await n(null, "anon")], [1, 0, 0], "read: admin / teacher / anon");
    await as(null, null, `delete from storage.objects where bucket_id = 'latency-clips'`);
  });

  await check("30: get_latency_summary: owner and admin yes, another teacher no", async () => {
    const s = (await as(A, "authenticated", `select public.get_latency_summary('${S30A}') as s`)).rows[0].s;
    eq([s.metrics.press_to_feedback_ms.median, s.metrics.stt_ms.median, s.metrics.word_to_dots_ms.median, s.avg_next_per_word, s.students.length],
      [3300, 640, 232, 4, 1], "summary");
    await as(D, "authenticated", `select public.get_latency_summary('${S30A}')`);
    await expectError(as(B, "authenticated", `select public.get_latency_summary('${S30A}')`), /Not your session/);
  });

  await check("30: get_latency_stats: admin only; n / mean / median / p90 / min / max / sd", async () => {
    await expectError(as(A, "authenticated", `select * from public.get_latency_stats('{}')`), /Only an admin/);
    await as(null, null, `insert into answer_timings (press_id, session_id, student_id, device_id, press_at, device_result_at)
      values (gen_random_uuid(), '${S30A}', '${ANA}', '${DEV1}', ${T(base)}, ${T(base + 4300)})`);
    const r = (await as(D, "authenticated", `select * from public.get_latency_stats('{"session_id":"${S30A}"}') where metric = 'press_to_feedback_ms'`)).rows[0];
    eq([r.n, r.mean, r.median, r.p90, r.min, r.max, r.sd], [2, 3800, 3800, 4200, 3300, 4300, 707.1], "stats");
    eq((await as(D, "authenticated", `select count(*)::int as n from public.get_latency_stats('{"is_test":true}')`)).rows, [{ n: 0 }], "is_test filter");
  });

  await check("30: E1 latency_test_answer: teacher refused, other types still fine, unknown type refused", async () => {
    await expectError(as(A, "authenticated", `insert into device_commands (device_id, session_id, command_type, payload)
      values ('${DEV1}', '${S30A}', 'latency_test_answer', '{}')`), /row-level security/);
    const ok = await as(A, "authenticated", `insert into device_commands (device_id, session_id, command_type, payload)
      values ('${DEV1}', '${S30A}', 'session_paused', '{"chunk":""}') returning id`);
    await as(null, null, `delete from device_commands where id = '${ok.rows[0].id}'`);
    await expectError(as(null, null, `insert into device_commands (device_id, command_type) values ('${DEV1}', 'bogus')`), /check constraint/);
  });

  await check("30: E3 a teacher can't mark a session as a test (insert or update), other edits still work", async () => {
    await expectError(as(A, "authenticated", `update sessions set is_test = true where id = '${S30A}'`), /Only an admin/);
    await expectError(as(A, "authenticated", `update sessions set latency_test_type = 'dots' where id = '${S30A}'`), /Only an admin/);
    await expectError(as(A, "authenticated", `insert into sessions (teacher_id, name, is_test) values ('${A}', 'x', true)`), /Only an admin/);
    eq((await as(A, "authenticated", `update sessions set name = 's30a renamed' where id = '${S30A}' returning is_test`)).rows, [{ is_test: false }], "rename");
  });

  let testSession;
  await check("30: create_latency_test_session: non-admin refused; device in an unfinished session refused", async () => {
    await expectError(as(A, "authenticated", `select public.create_latency_test_session('${DEV3}')`), /Only an admin/);
    await as(null, null, `insert into session_students (session_id, student_id) values ('${S30A}', '${ANA}')`);
    await expectError(as(D, "authenticated", `select public.create_latency_test_session('${DEV1}')`), /isn't finished \(in_progress\)/);
    eq((await as(null, null, `select paired_student_id from devices where id = '${DEV1}'`)).rows, [{ paired_student_id: ANA }], "untouched");
    await expectError(as(D, "authenticated", `select public.create_latency_test_session('${DEV3}', 'nope')`), /test type/);
  });

  await check("30: create → TEST01 test session, device paired to TEST01, previous learner kept, logged", async () => {
    await as(null, null, `insert into students (id, teacher_id, full_name) values ('${C30}', '${A}', 'B07')`);
    await as(null, null, `update devices set paired_student_id = '${C30}' where id = '${DEV3}'`);
    const r = (await as(D, "authenticated", `select public.create_latency_test_session('${DEV3}', 'answer') as r`)).rows[0].r;
    testSession = r.session_id;
    eq(r.previous_student_id, C30, "previous");
    const s = (await as(null, null, `select s.teacher_id, s.is_test, s.latency_test_type, st.full_name, d.paired_student_id = st.id as paired
      from sessions s join session_students ss on ss.session_id = s.id join students st on st.id = ss.student_id
      join devices d on d.id = '${DEV3}' where s.id = '${testSession}'`)).rows;
    eq(s, [{ teacher_id: D, is_test: true, latency_test_type: "answer", full_name: "TEST01", paired: true }], "session");
    const log = (await as(null, null, `select message from system_logs where event = 'latency_test_started' and session_id = '${testSession}'`)).rows;
    eq(log, [{ message: "Latency test (answer) started on DOTS-0030: paired to TEST01, was B07" }], "log");
    await expectError(as(D, "authenticated", `select public.create_latency_test_session('${DEV3}')`), /already in a latency test/);
  });

  await check("30: admin can send latency_test_answer to the TEST01 device; teachers never see the test session", async () => {
    await as(D, "authenticated", `insert into device_commands (device_id, session_id, command_type, payload)
      values ('${DEV3}', '${testSession}', 'latency_test_answer', '{"press_id":"x"}')`);
    eq((await as(A, "authenticated", `select count(*)::int as n from sessions where id = '${testSession}'`)).rows, [{ n: 0 }], "A");
    eq((await as(A, "authenticated", `select count(*)::int as n from students where full_name = 'TEST01'`)).rows, [{ n: 0 }], "A students");
    eq((await as(A, "authenticated", `select count(*)::int as n from teacher_student_stats(null) where full_name = 'TEST01'`)).rows, [{ n: 0 }], "A stats");
  });

  await check("30: end_latency_test_session: non-admin refused; restores B07, finishes the session, logs; again = stored outcome", async () => {
    await expectError(as(A, "authenticated", `select public.end_latency_test_session('${testSession}')`), /Only an admin/);
    const r = (await as(D, "authenticated", `select public.end_latency_test_session('${testSession}') as r`)).rows[0].r;
    eq([r.outcome, r.already_ended], ["restored", false], "outcome");
    eq((await as(null, null, `select paired_student_id from devices where id = '${DEV3}'`)).rows, [{ paired_student_id: C30 }], "paired back");
    eq((await as(null, null, `select status from sessions where id = '${testSession}'`)).rows, [{ status: "finished" }], "finished");
    eq((await as(null, null, `select message from system_logs where event = 'latency_test_ended' and session_id = '${testSession}'`)).rows,
      [{ message: "Latency test ended on DOTS-0030: paired back to B07" }], "log");
    const again = (await as(D, "authenticated", `select public.end_latency_test_session('${testSession}') as r`)).rows[0].r;
    eq([again.outcome, again.already_ended], ["restored", true], "again");
  });

  await check("30: end leaves the device unpaired when the learner got another device meanwhile", async () => {
    const r = (await as(D, "authenticated", `select public.create_latency_test_session('${DEV3}', 'dots') as r`)).rows[0].r;
    await as(null, null, `update devices set paired_student_id = '${C30}' where id = '${DEV2}'`);
    const e = (await as(D, "authenticated", `select public.end_latency_test_session('${r.session_id}') as r`)).rows[0].r;
    eq(e.outcome, "not_restored_learner_has_device", "outcome");
    eq((await as(null, null, `select paired_student_id from devices where id = '${DEV3}'`)).rows, [{ paired_student_id: null }], "unpaired");
    await as(null, null, `update devices set paired_student_id = '${BEA}' where id = '${DEV2}'`);
    await as(null, null, `update devices set paired_student_id = null where id = '${DEV3}'`);
    await as(null, null, `delete from sessions where id = '${r.session_id}'`);
  });

  await check("30: E2 speech_grading_agreement leaves out a reviewed test session", async () => {
    const agree = () => as(D, "authenticated", `select * from public.speech_grading_agreement()`).then((r) => r.rows[0]);
    const before = await agree();
    await as(null, null, `update sessions set reviewed_at = now() where id = '${testSession}'`);
    await as(null, null, `insert into word_attempts (student_id, session_id, word, is_correct, graded_by)
      select ss.student_id, '${testSession}', 'CAT', true, 'auto' from session_students ss where ss.session_id = '${testSession}'`);
    eq(await agree(), before, "unchanged");
    await as(null, null, `update sessions set is_test = false where id = '${testSession}'`);
    eq((await agree()).reviewed_sessions, before.reviewed_sessions + 1, "counted once not a test");
    await as(null, null, `update sessions set is_test = true where id = '${testSession}'`);
  });

  await check("33: raw trials + runs: admin only; anon can't execute", async () => {
    for (const q of [`select * from public.get_latency_answer_trials('{}')`, `select * from public.get_latency_command_trials('{}')`,
      `select * from public.get_latency_runs()`]) {
      await expectError(as(A, "authenticated", q), /Only an admin/);
      await expectError(as(null, "anon", q), /permission denied/);
    }
  });

  await check("33: answer trials: one row per timing, device code + learner code, no student_id, trial_no per session", async () => {
    const rows = (await as(D, "authenticated", `select * from public.get_latency_answer_trials('{"session_id":"${S30A}"}') t`)).rows.map((r) => r.t);
    eq(rows.length, 2, "two timings in S30A");
    eq(rows.map((r) => r.trial_no), [1, 2], "trial_no");
    eq(rows[0].press_id, PA, "oldest first");
    eq([rows[0].press_to_feedback_ms, "student_id" in rows[0], !!rows[0].student_code, !!rows[0].device_code], [3300, false, true, true], "fields");
    eq((await as(D, "authenticated", `select count(*)::int as n from public.get_latency_answer_trials('{"session_id":"${S30A}","limit":1}')`)).rows, [{ n: 1 }], "limit");
    eq((await as(D, "authenticated", `select count(*)::int as n from public.get_latency_answer_trials('{"is_test":true,"session_id":"${S30A}"}')`)).rows, [{ n: 0 }], "is_test filter");
  });

  await check("33: command trials: words only (no clears, no latency_test_answer); C4−C1 kept", async () => {
    await as(null, null, `insert into device_commands (device_id, session_id, command_type, payload, app_sent_at, device_received_at)
      values ('${DEV1}', '${S30A}', 'display_chunk', '{"chunk":""}', now(), now()),
             ('${DEV1}', '${S30A}', 'latency_test_answer', '{"press_id":"x"}', now(), now())`);
    const rows = (await as(D, "authenticated", `select * from public.get_latency_command_trials('{"session_id":"${S30A}"}') t`)).rows.map((r) => r.t);
    eq(rows.map((r) => [r.command_id, Number(r.word_to_dots_ms), r.trial_no, !!r.device_code]), [[CMD, 412, 1, true]], "only the word");
  });

  await check("33: get_latency_runs lists the test runs with device code, type and counts", async () => {
    const r = (await as(D, "authenticated", `select * from public.get_latency_runs(50) where session_id = '${testSession}'`)).rows;
    eq(r.map((x) => [x.device_code, x.test_type, x.end_outcome, x.answer_trials, x.word_trials]), [["DOTS-0030", "answer", "restored", 0, 0]], "run");
  });

  await check("30: runs again without changing anything", async () => {
    const pol = () => as(null, null, `select count(*)::int as n from pg_policies where tablename in
      ('answer_timings','word_button_counts','device_clock_syncs','latency_test_runs','device_commands')`).then((r) => r.rows[0].n);
    const n = await pol();
    await db.exec(readFileSync(join(migDir, mig30), "utf8"));
    eq(await pol(), n, "policies");
    eq((await as(null, null, `select count(*)::int as n from answer_timings where session_id = '${S30A}'`)).rows, [{ n: 2 }], "rows kept");
    eq((await as(null, null, `select count(*)::int as n from pg_constraint where conname = 'device_commands_command_type_check' and not convalidated`)).rows, [{ n: 1 }], "check NOT VALID");
  });

  // tidy up (sessions cascade to timings, counts, runs, session words)
  testSession ??= "00000000-0000-0000-0000-000000000000";
  await as(null, null, `delete from device_clock_syncs`);
  await as(null, null, `delete from device_commands where session_id in ('${S30A}', '${S30B}', '${testSession}')`);
  await as(null, null, `delete from sessions where id in ('${S30A}', '${S30B}', '${testSession}')`);
  await as(null, null, `delete from session_students where session_id in ('${S30A}', '${S30B}', '${testSession}')`);
  await as(null, null, `delete from students where id = '${C30}' or full_name = 'TEST01'`);
  await as(null, null, `delete from devices where id = '${DEV3}'`);
}

console.log(failures ? `\n${failures} FAILED` : "\nall passed");
process.exit(failures ? 1 : 0);
