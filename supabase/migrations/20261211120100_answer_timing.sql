-- 30 · Answer timing, button counts, clock syncs and latency tests
-- Phase 1 (backend) of docs/answer-timing-plan.md.
--
-- ADDITIVE, except for the three approved changes to existing objects
-- (marked E1–E3 below). No table or column is dropped, no row is deleted,
-- no existing row is rewritten:
--   - new columns are nullable, or have a constant default (sessions.is_test
--     = false: no table rewrite on Postgres 11+)
--   - E1 re-creates device_commands_command_type_check NOT VALID, so existing
--     rows are not checked again
--
-- What is new
--   tables     answer_timings, word_button_counts, device_clock_syncs,
--              latency_test_runs
--   columns    sessions.is_test, sessions.latency_test_type,
--              device_commands.app_sent_at / device_received_at /
--              displayed_at / rssi_dbm / active_devices
--   views      answer_timing_metrics, command_latency_metrics
--              (security_invoker = on: they follow the readers' RLS)
--   functions  get_latency_summary, get_latency_stats, mark_timing_seen,
--              server_time, record_phone_clock_sync,
--              create_latency_test_session, end_latency_test_session
--              + small helpers (latency_ms, latency_session_flags,
--              latency_device_clock, latency_phone_clock, student_log_code)
--   policies   SELECT for the session's teacher and for admins on the new
--              tables; no client INSERT / UPDATE / DELETE anywhere. One new
--              RESTRICTIVE policy on device_commands: only an admin may
--              insert a latency_test_answer command.
--   realtime   answer_timings is added to supabase_realtime
--
-- Changes to existing objects (approved 11 Dec 2026)
--   E1  device_commands_command_type_check: + 'latency_test_answer' (NOT VALID)
--   E2  speech_grading_agreement(): leaves out test sessions (is_test)
--   E3  new trigger sessions_is_test_guard on sessions: only an admin (or the
--       service role / SQL editor) can set or change is_test and
--       latency_test_type
--
-- Clocks and units
--   Every *_at column is timestamptz. Device times (T1, T4, T5, T11, C3, C4)
--   come from the device's NTP clock, app times (T3, T10, C1) from the phone,
--   the rest from the server. offset_ms = server − client, so
--   server time ≈ client time + offset_ms. Durations are whole milliseconds.
--
-- ORDER: run this BEFORE deploying the new grade-answer and device-telemetry.
-- (The old grade-answer keeps working after it: nothing it uses changes.)

begin;

-- ════════════════════════════════════════════════════════════════════════════
-- Part A · New columns on existing tables
-- ════════════════════════════════════════════════════════════════════════════

alter table public.sessions
  add column if not exists is_test           boolean not null default false,
  add column if not exists latency_test_type text;   -- dots | answer | full (test sessions only)

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'sessions_latency_test_type_check') then
    alter table public.sessions
      add constraint sessions_latency_test_type_check
      check (latency_test_type is null or latency_test_type in ('dots', 'answer', 'full'));
  end if;
end $$;

alter table public.device_commands
  add column if not exists app_sent_at        timestamptz,  -- C1, phone clock (app, Phase 3)
  add column if not exists device_received_at timestamptz,  -- C3, device clock (device-telemetry)
  add column if not exists displayed_at       timestamptz,  -- C4, device clock (device-telemetry)
  add column if not exists rssi_dbm           smallint,     -- Wi-Fi signal when the command arrived
  add column if not exists active_devices     smallint;     -- devices active in the trial (1 or 2)

-- ════════════════════════════════════════════════════════════════════════════
-- Part B · E1: the latency_test_answer command type
-- Same list as before + 'latency_test_answer'. NOT VALID, like the current
-- constraint: existing rows are not re-checked. Inside this transaction, so
-- there is no moment without the check.
-- ════════════════════════════════════════════════════════════════════════════

alter table public.device_commands drop constraint if exists device_commands_command_type_check;
alter table public.device_commands
  add constraint device_commands_command_type_check
  check (command_type = any (array['display_chunk', 'session_started', 'session_paused',
                                   'session_resumed', 'session_finished', 'latency_test_answer']))
  not valid;

-- Only an admin may send one (teachers keep every other command type).
-- RESTRICTIVE = ANDed with the existing "Teachers can insert own device
-- commands" policy, which is not changed.
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'device_commands'
                   and policyname = 'Only admins send latency test commands') then
    create policy "Only admins send latency test commands"
      on public.device_commands as restrictive for insert to authenticated
      with check (command_type <> 'latency_test_answer' or public.is_admin());
  end if;
end $$;

-- ════════════════════════════════════════════════════════════════════════════
-- Part C · New tables
-- Deletes follow answer_attempts: removing a session, session word or student
-- removes its rows; removing a device only clears device_id.
-- ════════════════════════════════════════════════════════════════════════════

-- One row per ANSWER press, keyed by the press_id the device makes.
create table if not exists public.answer_timings (
  id                      uuid primary key default gen_random_uuid(),
  press_id                uuid not null constraint answer_timings_press_id_key unique,
  session_id              uuid references public.sessions (id) on delete cascade,
  session_word_id         uuid references public.session_words (id) on delete cascade,
  student_id              uuid references public.students (id) on delete cascade,
  device_id               uuid references public.devices (id) on delete set null,
  answer_attempt_id       uuid references public.answer_attempts (id) on delete set null,
  press_at                timestamptz,  -- T1  device: ANSWER goes down (latency test: streaming starts)
  press_event_received_at timestamptz,  -- T2  server: grade-answer writes this row (≈ end of upload: the gateway buffers the body)
  app_press_seen_at       timestamptz,  -- T3  phone:  dashboard shows the press
  release_at              timestamptz,  -- T4  device: recording stops
  upload_done_at          timestamptz,  -- T5  device: last audio chunk sent
  function_received_at    timestamptz,  -- T6  server: grade-answer starts (≈ end of upload: the gateway buffers the body)
  audio_received_at       timestamptz,  --     server: the whole recording has arrived
  stt_started_at          timestamptz,  -- T7  server: request sent to Groq
  stt_finished_at         timestamptz,  -- T8  server: transcript received
  result_saved_at         timestamptz,  -- T9  server: word_attempts saved
  app_result_seen_at      timestamptz,  -- T10 phone:  dashboard shows the result
  device_result_at        timestamptz,  -- T11 device: result sound starts
  result                  text constraint answer_timings_result_check
                          check (result is null or result in ('correct', 'wrong', 'review', 'error', 'no_word')),
  clock_synced            boolean not null default true,  -- false: a device time was missing or > 24 h off
  firmware_version        text,
  rssi_dbm                smallint,
  audio_duration_ms       integer,      -- from the WAV header (grade-answer)
  active_devices          smallint,
  clock_offset_ms         double precision,  -- device's own offset at the time (server − device)
  clock_rtt_ms            double precision,  -- its round trip; error margin ≈ rtt / 2
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now()
);

create index if not exists answer_timings_session_id_idx      on public.answer_timings (session_id);
create index if not exists answer_timings_session_word_id_idx on public.answer_timings (session_word_id);
create index if not exists answer_timings_student_id_idx      on public.answer_timings (student_id);
create index if not exists answer_timings_device_id_idx       on public.answer_timings (device_id) where device_id is not null;
create index if not exists answer_timings_attempt_id_idx      on public.answer_timings (answer_attempt_id) where answer_attempt_id is not null;
create index if not exists answer_timings_created_at_idx      on public.answer_timings (created_at);

-- NEXT / BACK / ANSWER counts per learner per session word (latest values
-- the device reported; the device keeps them until a new word arrives).
create table if not exists public.word_button_counts (
  id              uuid primary key default gen_random_uuid(),
  session_id      uuid not null references public.sessions (id) on delete cascade,
  session_word_id uuid not null references public.session_words (id) on delete cascade,
  student_id      uuid not null references public.students (id) on delete cascade,
  device_id       uuid references public.devices (id) on delete set null,
  next_presses    integer not null default 0 check (next_presses >= 0),
  back_presses    integer not null default 0 check (back_presses >= 0),
  edge_presses    integer not null default 0 check (edge_presses >= 0),
  page_changes    integer not null default 0 check (page_changes >= 0),
  answer_taps     integer not null default 0 check (answer_taps >= 0),
  answer_holds    integer not null default 0 check (answer_holds >= 0),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint word_button_counts_one_per_word unique (session_word_id, student_id)
);

create index if not exists word_button_counts_session_id_idx on public.word_button_counts (session_id);
create index if not exists word_button_counts_student_id_idx on public.word_button_counts (student_id);
create index if not exists word_button_counts_device_id_idx  on public.word_button_counts (device_id) where device_id is not null;

-- Clock offset measurements (NTP-style, four timestamps).
--   offset = ((t1 − t0) + (t2 − t3)) / 2      (server − client)
--   rtt    = (t3 − t0) − (t2 − t1)
-- Devices report them through device-telemetry, phones through
-- record_phone_clock_sync().
create table if not exists public.device_clock_syncs (
  id         uuid primary key default gen_random_uuid(),
  source     text not null default 'device'
             constraint device_clock_syncs_source_check check (source in ('device', 'phone')),
  device_id  uuid references public.devices (id) on delete cascade,
  user_id    uuid references public.profiles (id) on delete cascade,
  session_id uuid references public.sessions (id) on delete set null,
  t0_client  timestamptz not null,   -- client sends
  t1_server  timestamptz not null,   -- server receives
  t2_server  timestamptz not null,   -- server replies
  t3_client  timestamptz not null,   -- client receives
  offset_ms  double precision generated always as (
               ((extract(epoch from (t1_server - t0_client)) + extract(epoch from (t2_server - t3_client))) * 500)::double precision
             ) stored,
  rtt_ms     double precision generated always as (
               ((extract(epoch from (t3_client - t0_client)) - extract(epoch from (t2_server - t1_server))) * 1000)::double precision
             ) stored,
  created_at timestamptz not null default now(),
  constraint device_clock_syncs_owner check ((source = 'device' and device_id is not null)
                                          or (source = 'phone' and user_id is not null)),
  constraint device_clock_syncs_order check (t3_client >= t0_client and t2_server >= t1_server)
);

-- a retried telemetry batch doesn't store the same sync twice
create unique index if not exists device_clock_syncs_device_t0_key
  on public.device_clock_syncs (device_id, t0_client) where source = 'device';
create index if not exists device_clock_syncs_device_time_idx on public.device_clock_syncs (device_id, t1_server);
create index if not exists device_clock_syncs_user_time_idx   on public.device_clock_syncs (user_id, t1_server) where user_id is not null;

-- One row per latency test session: which device, and who it was paired to
-- before (end_latency_test_session puts that back).
create table if not exists public.latency_test_runs (
  session_id          uuid primary key references public.sessions (id) on delete cascade,
  device_id           uuid references public.devices (id) on delete set null,
  test_student_id     uuid references public.students (id) on delete set null,
  previous_student_id uuid references public.students (id) on delete set null,
  started_by          uuid,
  started_at          timestamptz not null default now(),
  ended_at            timestamptz,
  ended_by            uuid,
  end_outcome         text
);

create index if not exists latency_test_runs_device_id_idx on public.latency_test_runs (device_id);

-- updated_at, with the existing helper (sessions / students use it too)
create or replace trigger answer_timings_updated_at
  before update on public.answer_timings
  for each row execute function public.update_updated_at();
create or replace trigger word_button_counts_updated_at
  before update on public.word_button_counts
  for each row execute function public.update_updated_at();

-- ── Rights: read only for signed-in users, writes only by the service role
-- (Edge Functions) and the SECURITY DEFINER functions below ────────────────
alter table public.answer_timings     enable row level security;
alter table public.word_button_counts enable row level security;
alter table public.device_clock_syncs enable row level security;
alter table public.latency_test_runs  enable row level security;

revoke all on public.answer_timings, public.word_button_counts,
              public.device_clock_syncs, public.latency_test_runs from anon;
revoke insert, update, delete, truncate, references, trigger
    on public.answer_timings, public.word_button_counts,
       public.device_clock_syncs, public.latency_test_runs from authenticated;
grant  select on public.answer_timings, public.word_button_counts,
                 public.device_clock_syncs, public.latency_test_runs to authenticated;
grant  select, insert, update, delete
    on public.answer_timings, public.word_button_counts,
       public.device_clock_syncs, public.latency_test_runs to service_role;

-- (policies on these NEW tables only; re-running replaces them)
drop policy if exists "Teachers can read their sessions' answer timings" on public.answer_timings;
create policy "Teachers can read their sessions' answer timings"
  on public.answer_timings for select to authenticated
  using (exists (select 1 from public.sessions s
                 where s.id = answer_timings.session_id and s.teacher_id = auth.uid()));
drop policy if exists "Admins can read answer timings" on public.answer_timings;
create policy "Admins can read answer timings"
  on public.answer_timings for select to authenticated
  using (public.is_admin());

drop policy if exists "Teachers can read their sessions' button counts" on public.word_button_counts;
create policy "Teachers can read their sessions' button counts"
  on public.word_button_counts for select to authenticated
  using (exists (select 1 from public.sessions s
                 where s.id = word_button_counts.session_id and s.teacher_id = auth.uid()));
drop policy if exists "Admins can read button counts" on public.word_button_counts;
create policy "Admins can read button counts"
  on public.word_button_counts for select to authenticated
  using (public.is_admin());

drop policy if exists "Users can read their own phone clock syncs" on public.device_clock_syncs;
create policy "Users can read their own phone clock syncs"
  on public.device_clock_syncs for select to authenticated
  using (user_id = auth.uid());
drop policy if exists "Admins can read clock syncs" on public.device_clock_syncs;
create policy "Admins can read clock syncs"
  on public.device_clock_syncs for select to authenticated
  using (public.is_admin());

drop policy if exists "Admins can read latency test runs" on public.latency_test_runs;
create policy "Admins can read latency test runs"
  on public.latency_test_runs for select to authenticated
  using (public.is_admin());

-- ════════════════════════════════════════════════════════════════════════════
-- Part D · E3: only an admin marks a session as a test
-- Teachers can update every column of their own sessions (existing policy);
-- this stops them setting is_test / latency_test_type. auth.uid() is null for
-- the service role and the SQL editor: allowed, like maintenance_blocks_me().
-- ════════════════════════════════════════════════════════════════════════════

create or replace function public.sessions_is_test_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    if not (new.is_test or new.latency_test_type is not null) then
      return new;
    end if;
  elsif new.is_test is not distinct from old.is_test
    and new.latency_test_type is not distinct from old.latency_test_type then
    return new;
  end if;

  if auth.uid() is null or public.is_admin() then
    return new;
  end if;
  raise exception 'Only an admin can mark a session as a test' using errcode = '42501';
end;
$$;

revoke execute on function public.sessions_is_test_guard() from public, anon, authenticated;

create or replace trigger sessions_is_test_guard
  before insert or update on public.sessions
  for each row execute function public.sessions_is_test_guard();

-- ════════════════════════════════════════════════════════════════════════════
-- Part E · E2: speech grading agreement leaves out test sessions
-- Same as migration 23, plus "and s.is_test is not true".
-- ════════════════════════════════════════════════════════════════════════════

create or replace function public.speech_grading_agreement()
returns table (reviewed_sessions int, voice_answers int, agreed int, still_review int)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.is_admin() then
    raise exception 'Only an admin can see this' using errcode = '42501';
  end if;

  return query
  with reviewed as (
    select s.id from sessions s where s.reviewed_at is not null and s.is_test is not true
  ),
  voice as (
    select wa.is_correct,
           wa.original_is_correct,
           wa.regraded_at is not null as regraded,
           coalesce(wa.needs_review, false) as needs_review
    from word_attempts wa
    join reviewed r on r.id = wa.session_id
    where (wa.regraded_at is null and wa.graded_by = 'auto')
       or (wa.regraded_at is not null and wa.original_graded_by = 'auto')
  )
  select (select count(*) from reviewed)::int,
         (count(*) filter (where v.regraded or not v.needs_review))::int,
         (count(*) filter (where (not v.regraded and not v.needs_review)
                              or (v.regraded and v.is_correct = v.original_is_correct)))::int,
         (count(*) filter (where not v.regraded and v.needs_review))::int
  from voice v;
end;
$$;

revoke execute on function public.speech_grading_agreement() from public, anon;
grant  execute on function public.speech_grading_agreement() to authenticated;

-- ════════════════════════════════════════════════════════════════════════════
-- Part F · Helpers
-- ════════════════════════════════════════════════════════════════════════════

-- Milliseconds from a to b (null if either is null)
create or replace function public.latency_ms(p_from timestamptz, p_to timestamptz)
returns bigint
language sql
immutable
as $$ select round(extract(epoch from (p_to - p_from)) * 1000)::bigint $$;

-- is_test / test type of a session, for the views (readers may not be able to
-- read the session row itself, e.g. an admin reading a teacher's timings)
create or replace function public.latency_session_flags(p_session uuid)
returns table (is_test boolean, test_type text)
language sql
stable
security definer
set search_path = public
as $$ select s.is_test, s.latency_test_type from public.sessions s where s.id = p_session $$;

-- The device's clock offset measured nearest to p_at (within 6 hours)
create or replace function public.latency_device_clock(p_device uuid, p_at timestamptz)
returns table (offset_ms double precision, rtt_ms double precision)
language sql
stable
security definer
set search_path = public
as $$
  select c.offset_ms, c.rtt_ms
  from public.device_clock_syncs c
  where c.source = 'device' and c.device_id = p_device
    and c.t1_server between p_at - interval '6 hours' and p_at + interval '6 hours'
  order by abs(extract(epoch from (c.t1_server - p_at)))
  limit 1
$$;

-- The phone clock offset of the session's teacher nearest to p_at (6 hours)
create or replace function public.latency_phone_clock(p_session uuid, p_at timestamptz)
returns table (offset_ms double precision, rtt_ms double precision)
language sql
stable
security definer
set search_path = public
as $$
  select c.offset_ms, c.rtt_ms
  from public.device_clock_syncs c
  join public.sessions s on s.id = p_session and c.user_id = s.teacher_id
  where c.source = 'phone'
    and c.t1_server between p_at - interval '6 hours' and p_at + interval '6 hours'
  order by abs(extract(epoch from (c.t1_server - p_at)))
  limit 1
$$;

-- How a student appears in logs: the code (B01, TEST01) when full_name is
-- one, otherwise S- + the first 6 hex digits of the id. Never a real name.
-- (Same rule as supabase/functions/_shared/student-code.ts.)
create or replace function public.student_log_code(p_student uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case when upper(btrim(s.full_name)) ~ '^[A-Z]{1,4}[0-9]{1,3}$' then upper(btrim(s.full_name))
              else 'S-' || left(replace(s.id::text, '-', ''), 6) end
  from public.students s where s.id = p_student
$$;

revoke execute on function public.latency_ms(timestamptz, timestamptz) from public, anon;
revoke execute on function public.latency_session_flags(uuid) from public, anon;
revoke execute on function public.latency_device_clock(uuid, timestamptz) from public, anon;
revoke execute on function public.latency_phone_clock(uuid, timestamptz) from public, anon;
revoke execute on function public.student_log_code(uuid) from public, anon, authenticated;
grant  execute on function public.latency_ms(timestamptz, timestamptz) to authenticated, service_role;
grant  execute on function public.latency_session_flags(uuid) to authenticated, service_role;
grant  execute on function public.latency_device_clock(uuid, timestamptz) to authenticated, service_role;
grant  execute on function public.latency_phone_clock(uuid, timestamptz) to authenticated, service_role;
grant  execute on function public.student_log_code(uuid) to service_role;

-- ════════════════════════════════════════════════════════════════════════════
-- Part G · Views (security_invoker: rows follow the reader's RLS)
-- *_ms          = raw difference of the stored times
-- *_corrected_ms = cross-clock metrics put on the server clock with the
--                 nearest offsets (null when an offset is missing)
-- *_clock_error_ms = rtt / 2 of the offset used (the error margin)
-- ════════════════════════════════════════════════════════════════════════════

create or replace view public.answer_timing_metrics
with (security_invoker = on) as
select
  a.id,
  a.press_id,
  a.session_id,
  a.session_word_id,
  a.student_id,
  a.device_id,
  a.answer_attempt_id,
  coalesce(f.is_test, false)                                  as is_test,
  f.test_type                                                 as latency_test_type,
  sw.word,
  length(sw.word)                                             as word_length,
  a.result,
  a.clock_synced,
  a.firmware_version,
  a.rssi_dbm,
  a.audio_duration_ms,
  a.active_devices,
  a.created_at,
  -- same clock
  public.latency_ms(a.press_at, a.device_result_at)           as press_to_feedback_ms,        -- T11 − T1 (headline)
  public.latency_ms(a.press_at, a.release_at)                 as recording_ms,                -- T4 − T1
  public.latency_ms(a.release_at, a.upload_done_at)           as upload_tail_ms,              -- T5 − T4
  public.latency_ms(a.release_at, a.device_result_at)         as answer_to_verdict_device_ms, -- T11 − T4
  public.latency_ms(a.audio_received_at, a.result_saved_at)   as backend_ms,                  -- T9 − audio received
  public.latency_ms(a.function_received_at, a.result_saved_at) as function_total_ms,          -- T9 − T6 (no speaking, no upload: the body is already buffered)
  public.latency_ms(a.stt_started_at, a.stt_finished_at)      as stt_ms,                      -- T8 − T7
  -- cross clocks, raw
  public.latency_ms(a.press_at, a.press_event_received_at)    as press_to_server_ms,          -- T2 − T1
  public.latency_ms(a.press_at, a.app_press_seen_at)          as press_to_dashboard_ms,       -- T3 − T1
  public.latency_ms(a.result_saved_at, a.app_result_seen_at)  as result_to_dashboard_ms,      -- T10 − T9
  public.latency_ms(a.release_at, a.app_result_seen_at)       as answer_to_verdict_app_ms,    -- T10 − T4
  public.latency_ms(a.press_at, a.app_result_seen_at)         as press_to_verdict_app_ms,     -- T10 − T1
  -- cross clocks, on the server clock
  round(public.latency_ms(a.press_at, a.press_event_received_at) - o.dev_off)::bigint            as press_to_server_corrected_ms,
  round(public.latency_ms(a.press_at, a.app_press_seen_at) + o.ph_off - o.dev_off)::bigint        as press_to_dashboard_corrected_ms,
  round(public.latency_ms(a.result_saved_at, a.app_result_seen_at) + o.ph_off)::bigint            as result_to_dashboard_corrected_ms,
  round(public.latency_ms(a.release_at, a.app_result_seen_at) + o.ph_off - o.dev_off)::bigint     as answer_to_verdict_app_corrected_ms,
  round(public.latency_ms(a.press_at, a.app_result_seen_at) + o.ph_off - o.dev_off)::bigint       as press_to_verdict_app_corrected_ms,
  -- the offsets used
  o.dev_off                                                   as device_clock_offset_ms,
  round(o.dev_rtt / 2)::bigint                                as device_clock_error_ms,
  o.ph_off                                                    as phone_clock_offset_ms,
  round(o.ph_rtt / 2)::bigint                                 as phone_clock_error_ms,
  -- the raw times, for exports
  a.press_at, a.press_event_received_at, a.app_press_seen_at, a.release_at, a.upload_done_at,
  a.function_received_at, a.audio_received_at, a.stt_started_at, a.stt_finished_at,
  a.result_saved_at, a.app_result_seen_at, a.device_result_at
from public.answer_timings a
left join public.session_words sw on sw.id = a.session_word_id
left join lateral public.latency_session_flags(a.session_id) f on true
left join lateral public.latency_device_clock(a.device_id, coalesce(a.press_event_received_at, a.created_at)) dc on true
left join lateral public.latency_phone_clock(a.session_id, coalesce(a.press_event_received_at, a.created_at)) pc on true
cross join lateral (
  select coalesce(a.clock_offset_ms, dc.offset_ms) as dev_off,
         coalesce(a.clock_rtt_ms, dc.rtt_ms)       as dev_rtt,
         pc.offset_ms                              as ph_off,
         pc.rtt_ms                                 as ph_rtt
) o;

create or replace view public.command_latency_metrics
with (security_invoker = on) as
select
  dc.id                                                       as command_id,
  dc.device_id,
  dc.session_id,
  dc.command_type,
  dc.payload->>'word'                                         as word,
  length(dc.payload->>'word')                                 as word_length,
  dc.payload->>'chunk'                                        as chunk,
  case when dc.payload->>'chunk_index' ~ '^[0-9]{1,4}$' then (dc.payload->>'chunk_index')::int end as chunk_index,
  dc.payload->>'session_word_id'                              as session_word_id,
  coalesce(f.is_test, false)                                  as is_test,
  f.test_type                                                 as latency_test_type,
  dc.rssi_dbm,
  dc.active_devices,
  dc.created_at,
  -- same clock
  public.latency_ms(dc.device_received_at, dc.displayed_at)   as dots_raise_ms,               -- C4 − C3
  -- cross clocks, raw
  public.latency_ms(dc.app_sent_at, dc.created_at)            as app_to_server_ms,            -- C2 − C1
  public.latency_ms(dc.created_at, dc.device_received_at)     as command_delivery_ms,         -- C3 − C2
  public.latency_ms(dc.created_at, dc.displayed_at)           as send_to_dots_ms,             -- C4 − C2
  public.latency_ms(dc.app_sent_at, dc.displayed_at)          as word_to_dots_ms,             -- C4 − C1 (headline)
  -- cross clocks, on the server clock
  round(public.latency_ms(dc.app_sent_at, dc.created_at) - o.ph_off)::bigint                as app_to_server_corrected_ms,
  round(public.latency_ms(dc.created_at, dc.device_received_at) + o.dev_off)::bigint        as command_delivery_corrected_ms,
  round(public.latency_ms(dc.created_at, dc.displayed_at) + o.dev_off)::bigint              as send_to_dots_corrected_ms,
  round(public.latency_ms(dc.app_sent_at, dc.displayed_at) + o.dev_off - o.ph_off)::bigint  as word_to_dots_corrected_ms,
  o.dev_off                                                   as device_clock_offset_ms,
  round(o.dev_rtt / 2)::bigint                                as device_clock_error_ms,
  o.ph_off                                                    as phone_clock_offset_ms,
  round(o.ph_rtt / 2)::bigint                                 as phone_clock_error_ms,
  dc.app_sent_at, dc.device_received_at, dc.displayed_at
from public.device_commands dc
left join lateral public.latency_session_flags(dc.session_id) f on true
left join lateral public.latency_device_clock(dc.device_id, dc.created_at) dcl on true
left join lateral public.latency_phone_clock(dc.session_id, dc.created_at) pc on true
cross join lateral (
  select dcl.offset_ms as dev_off, dcl.rtt_ms as dev_rtt, pc.offset_ms as ph_off, pc.rtt_ms as ph_rtt
) o
where dc.app_sent_at is not null or dc.device_received_at is not null or dc.displayed_at is not null;

revoke all on public.answer_timing_metrics, public.command_latency_metrics from anon;
revoke insert, update, delete, truncate, references, trigger
    on public.answer_timing_metrics, public.command_latency_metrics from authenticated;
grant  select on public.answer_timing_metrics, public.command_latency_metrics to authenticated, service_role;

-- ════════════════════════════════════════════════════════════════════════════
-- Part H · Functions for the app
-- ════════════════════════════════════════════════════════════════════════════

-- Median and 90th percentile of each metric for one session, overall and per
-- student, plus the average NEXT / BACK presses per word. Cross-clock
-- metrics use the corrected value when there is one, else the raw value.
-- The session's teacher or an admin.
create or replace function public.get_latency_summary(p_session uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_result jsonb;
begin
  if auth.uid() is null
     or not (exists (select 1 from sessions s where s.id = p_session and s.teacher_id = auth.uid())
             or public.is_admin()) then
    raise exception 'Not your session' using errcode = '42501';
  end if;

  with m as (
    select a.student_id, k.metric, k.v::double precision as v
    from answer_timing_metrics a
    cross join lateral (values
      ('press_to_feedback_ms',        a.press_to_feedback_ms),
      ('recording_ms',                a.recording_ms),
      ('upload_tail_ms',              a.upload_tail_ms),
      ('backend_ms',                  a.backend_ms),
      ('stt_ms',                      a.stt_ms),
      ('answer_to_verdict_device_ms', a.answer_to_verdict_device_ms),
      ('answer_to_verdict_app_ms',    coalesce(a.answer_to_verdict_app_corrected_ms, a.answer_to_verdict_app_ms)),
      ('press_to_verdict_app_ms',     coalesce(a.press_to_verdict_app_corrected_ms, a.press_to_verdict_app_ms)),
      ('press_to_dashboard_ms',       coalesce(a.press_to_dashboard_corrected_ms, a.press_to_dashboard_ms)),
      ('result_to_dashboard_ms',      coalesce(a.result_to_dashboard_corrected_ms, a.result_to_dashboard_ms))
    ) k(metric, v)
    where a.session_id = p_session and k.v is not null
  ),
  cm as (
    select k.metric, k.v::double precision as v
    from command_latency_metrics c
    cross join lateral (values
      ('word_to_dots_ms',     coalesce(c.word_to_dots_corrected_ms, c.word_to_dots_ms)),
      ('send_to_dots_ms',     coalesce(c.send_to_dots_corrected_ms, c.send_to_dots_ms)),
      ('command_delivery_ms', coalesce(c.command_delivery_corrected_ms, c.command_delivery_ms)),
      ('dots_raise_ms',       c.dots_raise_ms)
    ) k(metric, v)
    where c.session_id = p_session and k.v is not null
  ),
  overall as (
    select metric, jsonb_build_object(
             'n', count(*),
             'median', round(percentile_cont(0.5) within group (order by v)::numeric),
             'p90',    round(percentile_cont(0.9) within group (order by v)::numeric)) as s
    from (select metric, v from m union all select metric, v from cm) x
    group by metric
  ),
  per_student_metric as (
    select student_id, metric, jsonb_build_object(
             'n', count(*),
             'median', round(percentile_cont(0.5) within group (order by v)::numeric),
             'p90',    round(percentile_cont(0.9) within group (order by v)::numeric)) as s
    from m where student_id is not null
    group by student_id, metric
  ),
  counts as (
    select student_id,
           count(*) as words,
           round(avg(next_presses)::numeric, 2) as avg_next,
           round(avg(back_presses)::numeric, 2) as avg_back
    from word_button_counts
    where session_id = p_session
    group by student_id
  ),
  students as (
    select ids.student_id,
           jsonb_build_object(
             'student_id', ids.student_id,
             'metrics', coalesce((select jsonb_object_agg(p.metric, p.s) from per_student_metric p
                                  where p.student_id = ids.student_id), '{}'::jsonb),
             'words_counted', coalesce(c.words, 0),
             'avg_next_per_word', c.avg_next,
             'avg_back_per_word', c.avg_back) as j
    from (select student_id from m where student_id is not null
          union select student_id from counts) ids
    left join counts c on c.student_id = ids.student_id
  )
  select jsonb_build_object(
           'session_id', p_session,
           'metrics', coalesce((select jsonb_object_agg(metric, s) from overall), '{}'::jsonb),
           'students', coalesce((select jsonb_agg(j order by student_id) from students), '[]'::jsonb),
           'avg_next_per_word', (select round(avg(next_presses)::numeric, 2) from word_button_counts where session_id = p_session),
           'avg_back_per_word', (select round(avg(back_presses)::numeric, 2) from word_button_counts where session_id = p_session))
    into v_result;
  return v_result;
end;
$$;

-- Admin only: n, mean, median, p90, min, max and SD of every metric.
-- p_filters (all optional): {"from": ts, "to": ts, "device_id": uuid,
--   "session_id": uuid, "is_test": true|false, "test_type": "dots"|"answer"|"full",
--   "active_devices": 1|2}
create or replace function public.get_latency_stats(p_filters jsonb default '{}'::jsonb)
returns table (metric text, n int, mean double precision, median double precision, p90 double precision,
               min double precision, max double precision, sd double precision)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  f        jsonb       := coalesce(p_filters, '{}'::jsonb);
  v_from   timestamptz := (f->>'from')::timestamptz;
  v_to     timestamptz := (f->>'to')::timestamptz;
  v_device uuid        := (f->>'device_id')::uuid;
  v_sess   uuid        := (f->>'session_id')::uuid;
  v_test   boolean     := (f->>'is_test')::boolean;
  v_type   text        := f->>'test_type';
  v_active int         := (f->>'active_devices')::int;
begin
  if not public.is_admin() then
    raise exception 'Only an admin can see this' using errcode = '42501';
  end if;

  return query
  with a as (
    select * from answer_timing_metrics t
    where (v_from is null or t.created_at >= v_from)
      and (v_to is null or t.created_at < v_to)
      and (v_device is null or t.device_id = v_device)
      and (v_sess is null or t.session_id = v_sess)
      and (v_test is null or t.is_test = v_test)
      and (v_type is null or t.latency_test_type = v_type)
      and (v_active is null or t.active_devices = v_active)
  ),
  c as (
    select * from command_latency_metrics t
    where (v_from is null or t.created_at >= v_from)
      and (v_to is null or t.created_at < v_to)
      and (v_device is null or t.device_id = v_device)
      and (v_sess is null or t.session_id = v_sess)
      and (v_test is null or t.is_test = v_test)
      and (v_type is null or t.latency_test_type = v_type)
      and (v_active is null or t.active_devices = v_active)
  ),
  vals as (
    select k.metric, k.v::double precision as v
    from a cross join lateral (values
      ('press_to_feedback_ms',                a.press_to_feedback_ms),
      ('recording_ms',                        a.recording_ms),
      ('upload_tail_ms',                      a.upload_tail_ms),
      ('answer_to_verdict_device_ms',         a.answer_to_verdict_device_ms),
      ('backend_ms',                          a.backend_ms),
      ('function_total_ms',                   a.function_total_ms),
      ('stt_ms',                              a.stt_ms),
      ('audio_duration_ms',                   a.audio_duration_ms::bigint),
      ('press_to_server_ms',                  a.press_to_server_ms),
      ('press_to_server_corrected_ms',        a.press_to_server_corrected_ms),
      ('press_to_dashboard_ms',               a.press_to_dashboard_ms),
      ('press_to_dashboard_corrected_ms',     a.press_to_dashboard_corrected_ms),
      ('result_to_dashboard_ms',              a.result_to_dashboard_ms),
      ('result_to_dashboard_corrected_ms',    a.result_to_dashboard_corrected_ms),
      ('answer_to_verdict_app_ms',            a.answer_to_verdict_app_ms),
      ('answer_to_verdict_app_corrected_ms',  a.answer_to_verdict_app_corrected_ms),
      ('press_to_verdict_app_ms',             a.press_to_verdict_app_ms),
      ('press_to_verdict_app_corrected_ms',   a.press_to_verdict_app_corrected_ms)
    ) k(metric, v)
    where k.v is not null
    union all
    select k.metric, k.v::double precision
    from c cross join lateral (values
      ('dots_raise_ms',                  c.dots_raise_ms),
      ('app_to_server_ms',               c.app_to_server_ms),
      ('app_to_server_corrected_ms',     c.app_to_server_corrected_ms),
      ('command_delivery_ms',            c.command_delivery_ms),
      ('command_delivery_corrected_ms',  c.command_delivery_corrected_ms),
      ('send_to_dots_ms',                c.send_to_dots_ms),
      ('send_to_dots_corrected_ms',      c.send_to_dots_corrected_ms),
      ('word_to_dots_ms',                c.word_to_dots_ms),
      ('word_to_dots_corrected_ms',      c.word_to_dots_corrected_ms)
    ) k(metric, v)
    where k.v is not null
  )
  select vals.metric,
         count(*)::int,
         round(avg(vals.v)::numeric, 1)::double precision,
         round(percentile_cont(0.5) within group (order by vals.v)::numeric, 1)::double precision,
         round(percentile_cont(0.9) within group (order by vals.v)::numeric, 1)::double precision,
         min(vals.v),
         max(vals.v),
         round(stddev_samp(vals.v)::numeric, 1)::double precision
  from vals
  group by vals.metric
  order by vals.metric;
end;
$$;

-- The app's only way to write T3 / T10. p_kind: 'press' (T3) or 'result'
-- (T10). p_seen_at = the phone's time when it saw it (default: now()).
-- The first value is kept. Returns false when nothing was stored (no such
-- press yet, already set, or a time more than 24 h from the server's).
-- Another teacher's press: error 42501.
create or replace function public.mark_timing_seen(p_press_id uuid, p_kind text, p_seen_at timestamptz default null)
returns boolean
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_owner  uuid;
  v_exists boolean;
  v_at     timestamptz := coalesce(p_seen_at, now());
begin
  if auth.uid() is null then
    raise exception 'Sign in first' using errcode = '42501';
  end if;
  if p_kind is null or p_kind not in ('press', 'result') then
    raise exception 'kind must be press or result' using errcode = '22023';
  end if;

  select true, s.teacher_id into v_exists, v_owner
  from answer_timings a
  left join sessions s on s.id = a.session_id
  where a.press_id = p_press_id;

  if v_exists is null then
    return false;  -- not written yet: the app may call again with the same p_seen_at
  end if;
  if v_owner is distinct from auth.uid() then
    raise exception 'Not your session' using errcode = '42501';
  end if;
  if abs(extract(epoch from (v_at - now()))) > 86400 then
    return false;
  end if;

  if p_kind = 'press' then
    update answer_timings set app_press_seen_at = v_at
    where press_id = p_press_id and app_press_seen_at is null;
  else
    update answer_timings set app_result_seen_at = v_at
    where press_id = p_press_id and app_result_seen_at is null;
  end if;
  return found;
end;
$$;

-- Server receive / reply time in epoch ms, for the phone's clock offset
create or replace function public.server_time()
returns jsonb
language plpgsql
volatile
as $$
declare
  v_t1 timestamptz := clock_timestamp();
begin
  return jsonb_build_object(
    't1', floor(extract(epoch from v_t1) * 1000)::bigint,
    't2', floor(extract(epoch from clock_timestamp()) * 1000)::bigint);
end;
$$;

-- The phone stores one offset measurement (epoch ms). t1 / t2 come from
-- server_time(); t0 / t3 are the phone's send / receive times.
create or replace function public.record_phone_clock_sync(
  p_t0 bigint, p_t1 bigint, p_t2 bigint, p_t3 bigint, p_session uuid default null)
returns uuid
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_t0 timestamptz := to_timestamp(p_t0 / 1000.0);
  v_t1 timestamptz := to_timestamp(p_t1 / 1000.0);
  v_t2 timestamptz := to_timestamp(p_t2 / 1000.0);
  v_t3 timestamptz := to_timestamp(p_t3 / 1000.0);
begin
  if auth.uid() is null or not (public.is_teacher() or public.is_admin()) then
    raise exception 'Only a signed-in teacher or admin' using errcode = '42501';
  end if;
  if p_session is not null
     and not exists (select 1 from sessions s where s.id = p_session and s.teacher_id = auth.uid()) then
    raise exception 'Not your session' using errcode = '42501';
  end if;
  if p_t0 is null or p_t1 is null or p_t2 is null or p_t3 is null
     or abs(extract(epoch from (v_t1 - now()))) > 86400
     or abs(extract(epoch from (v_t2 - now()))) > 86400
     or abs(extract(epoch from (v_t0 - now()))) > 86400
     or abs(extract(epoch from (v_t3 - now()))) > 86400
     or v_t2 < v_t1 or v_t3 < v_t0 or (p_t2 - p_t1) > 60000 or (p_t3 - p_t0) > 60000 then
    raise exception 'Clock sync times out of range' using errcode = '22023';
  end if;

  insert into device_clock_syncs (source, user_id, session_id, t0_client, t1_server, t2_server, t3_client)
  values ('phone', auth.uid(), p_session, v_t0, v_t1, v_t2, v_t3)
  returning id into v_id;
  return v_id;
end;
$$;

-- Admin only. Makes a test session (is_test) for one device, with the test
-- learner TEST01 (made once per admin), and pairs the device to TEST01.
-- The device's previous learner is kept in latency_test_runs and put back by
-- end_latency_test_session(). Refused while the device's learner is in a
-- session that isn't finished, or the device is already in a test.
-- p_test_type: dots | answer | full.
create or replace function public.create_latency_test_session(p_device uuid, p_test_type text default 'full')
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_admin   uuid := auth.uid();
  v_code    text;
  v_prev    uuid;
  v_student uuid;
  v_session uuid;
  v_status  text;
begin
  if v_admin is null or not public.is_admin() then
    raise exception 'Only an admin can start a latency test' using errcode = '42501';
  end if;
  if p_test_type is null or p_test_type not in ('dots', 'answer', 'full') then
    raise exception 'test type must be dots, answer or full' using errcode = '22023';
  end if;

  select d.device_code, d.paired_student_id into v_code, v_prev
  from devices d where d.id = p_device
  for update;
  if not found then
    raise exception 'No such device' using errcode = 'P0002';
  end if;

  if exists (select 1 from latency_test_runs r where r.device_id = p_device and r.ended_at is null) then
    raise exception 'Device % is already in a latency test. End that test first.', v_code using errcode = 'P0001';
  end if;

  if v_prev is not null then
    select s.status into v_status
    from session_students ss join sessions s on s.id = ss.session_id
    where ss.student_id = v_prev and s.status <> 'finished'
    limit 1;
    if v_status is not null then
      raise exception 'Device % is in a session that isn''t finished (%). Finish it first.', v_code, v_status
        using errcode = 'P0001';
    end if;
  end if;

  select s.id into v_student from students s
  where s.teacher_id = v_admin and s.full_name = 'TEST01'
  order by s.id limit 1;
  if v_student is null then
    insert into students (teacher_id, full_name) values (v_admin, 'TEST01') returning id into v_student;
  end if;

  insert into sessions (teacher_id, name, type, status, is_test, latency_test_type)
  values (v_admin,
          format('Latency test · %s · %s · %s UTC', p_test_type, v_code,
                 to_char(now() at time zone 'UTC', 'YYYY-MM-DD HH24:MI')),
          'manual', 'pending', true, p_test_type)
  returning id into v_session;

  insert into session_students (session_id, student_id) values (v_session, v_student);

  insert into latency_test_runs (session_id, device_id, test_student_id, previous_student_id, started_by)
  values (v_session, p_device, v_student, v_prev, v_admin);

  if v_prev is distinct from v_student then
    update devices set paired_student_id = v_student where id = p_device;
  end if;

  insert into system_logs (level, source, event, message, device_id, session_id, meta)
  values ('info', 'database', 'latency_test_started',
          format('Latency test (%s) started on %s: paired to TEST01, was %s',
                 p_test_type, v_code, coalesce(public.student_log_code(v_prev), 'unpaired')),
          p_device, v_session,
          jsonb_build_object('test_type', p_test_type, 'test_student_id', v_student,
                             'previous_student_id', v_prev));

  return jsonb_build_object('session_id', v_session, 'student_id', v_student,
                            'device_id', p_device, 'previous_student_id', v_prev);
end;
$$;

-- Admin only. Finishes the test session and gives the device back to the
-- learner it had before. If someone re-paired the device during the test it
-- is left alone; if that learner now has another device, the test device is
-- left unpaired (one device per learner). Logged either way. Calling it
-- again returns the stored outcome.
create or replace function public.end_latency_test_session(p_session uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_run     latency_test_runs%rowtype;
  v_code    text;
  v_now     uuid;
  v_found   boolean := false;
  v_outcome text;
  v_level   text := 'info';
  v_msg     text;
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception 'Only an admin can end a latency test' using errcode = '42501';
  end if;

  select * into v_run from latency_test_runs r where r.session_id = p_session for update;
  if not found then
    raise exception 'Not a latency test session' using errcode = 'P0002';
  end if;
  if v_run.ended_at is not null then
    return jsonb_build_object('session_id', p_session, 'already_ended', true,
                              'outcome', v_run.end_outcome, 'device_id', v_run.device_id);
  end if;

  update sessions set status = 'finished', finished_at = coalesce(finished_at, now())
  where id = p_session and status <> 'finished';

  if v_run.device_id is not null then
    select d.device_code, d.paired_student_id into v_code, v_now
    from devices d where d.id = v_run.device_id
    for update;
    v_found := found;
  end if;

  if not v_found then
    v_outcome := 'device_missing';
    v_level := 'warn';
    v_msg := 'Latency test ended: the device no longer exists';
  elsif v_now is distinct from v_run.test_student_id then
    v_outcome := 'not_restored_repaired';
    v_level := 'warn';
    v_msg := format('Latency test ended on %s: not restored, it was re-paired to %s during the test',
                    v_code, coalesce(public.student_log_code(v_now), 'nobody'));
  elsif v_run.previous_student_id is null then
    update devices set paired_student_id = null where id = v_run.device_id;
    v_outcome := 'unpaired';
    v_msg := format('Latency test ended on %s: device unpaired, as before the test', v_code);
  elsif exists (select 1 from devices d where d.paired_student_id = v_run.previous_student_id
                  and d.id <> v_run.device_id) then
    update devices set paired_student_id = null where id = v_run.device_id;
    v_outcome := 'not_restored_learner_has_device';
    v_level := 'warn';
    v_msg := format('Latency test ended on %s: left unpaired, %s has another device now',
                    v_code, public.student_log_code(v_run.previous_student_id));
  else
    update devices set paired_student_id = v_run.previous_student_id where id = v_run.device_id;
    v_outcome := 'restored';
    v_msg := format('Latency test ended on %s: paired back to %s',
                    v_code, public.student_log_code(v_run.previous_student_id));
  end if;

  update latency_test_runs set ended_at = now(), ended_by = auth.uid(), end_outcome = v_outcome
  where session_id = p_session;

  insert into system_logs (level, source, event, message, device_id, session_id, meta)
  values (v_level, 'database', 'latency_test_ended', v_msg, v_run.device_id, p_session,
          jsonb_build_object('outcome', v_outcome, 'previous_student_id', v_run.previous_student_id,
                             'test_student_id', v_run.test_student_id));

  return jsonb_build_object('session_id', p_session, 'already_ended', false,
                            'outcome', v_outcome, 'device_id', v_run.device_id);
end;
$$;

revoke execute on function public.get_latency_summary(uuid) from public, anon;
revoke execute on function public.get_latency_stats(jsonb) from public, anon;
revoke execute on function public.mark_timing_seen(uuid, text, timestamptz) from public, anon;
revoke execute on function public.server_time() from public, anon;
revoke execute on function public.record_phone_clock_sync(bigint, bigint, bigint, bigint, uuid) from public, anon;
revoke execute on function public.create_latency_test_session(uuid, text) from public, anon;
revoke execute on function public.end_latency_test_session(uuid) from public, anon;
grant  execute on function public.get_latency_summary(uuid) to authenticated;
grant  execute on function public.get_latency_stats(jsonb) to authenticated;
grant  execute on function public.mark_timing_seen(uuid, text, timestamptz) to authenticated;
grant  execute on function public.server_time() to authenticated;
grant  execute on function public.record_phone_clock_sync(bigint, bigint, bigint, bigint, uuid) to authenticated;
grant  execute on function public.create_latency_test_session(uuid, text) to authenticated;
grant  execute on function public.end_latency_test_session(uuid) to authenticated;

-- ════════════════════════════════════════════════════════════════════════════
-- Part I · Realtime: the dashboard gets presses and results live
-- (Realtime applies the SELECT policies above to every subscriber.)
-- ════════════════════════════════════════════════════════════════════════════

do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables
                     where pubname = 'supabase_realtime' and schemaname = 'public'
                       and tablename = 'answer_timings') then
    alter publication supabase_realtime add table public.answer_timings;
  end if;
end $$;

commit;

-- ── Check after running ──────────────────────────────────────────────────────
-- select count(*) from public.sessions where is_test;                         -- 0
-- select count(*) from public.answer_timings;                                 -- 0
-- select pg_get_constraintdef(oid) from pg_constraint
--   where conname = 'device_commands_command_type_check';                     -- … latency_test_answer … NOT VALID
-- select tablename from pg_publication_tables
--   where pubname = 'supabase_realtime' and tablename = 'answer_timings';     -- 1 row
-- select policyname, cmd from pg_policies
--   where tablename in ('answer_timings', 'word_button_counts', 'device_clock_syncs', 'latency_test_runs');
--                                                                             -- 7 rows, all SELECT
-- select public.server_time();                                                -- {"t1": …, "t2": …}
-- select public.speech_grading_agreement();   -- error "Only an admin can see this" (as before)
--
-- ── ROLLBACK (only if needed; deploy the old grade-answer first) ─────────────
-- begin;
-- alter publication supabase_realtime drop table public.answer_timings;
-- drop function if exists public.end_latency_test_session(uuid), public.create_latency_test_session(uuid, text),
--   public.record_phone_clock_sync(bigint, bigint, bigint, bigint, uuid), public.server_time(),
--   public.mark_timing_seen(uuid, text, timestamptz), public.get_latency_stats(jsonb), public.get_latency_summary(uuid);
-- drop view if exists public.command_latency_metrics, public.answer_timing_metrics;
-- drop function if exists public.student_log_code(uuid), public.latency_phone_clock(uuid, timestamptz),
--   public.latency_device_clock(uuid, timestamptz), public.latency_session_flags(uuid), public.latency_ms(timestamptz, timestamptz);
-- drop table if exists public.latency_test_runs, public.device_clock_syncs, public.word_button_counts, public.answer_timings;
-- drop trigger if exists sessions_is_test_guard on public.sessions;
-- drop function if exists public.sessions_is_test_guard();
-- drop policy if exists "Only admins send latency test commands" on public.device_commands;
-- (E2: re-run the function from migration 23. E1: re-add the old list NOT VALID,
--  only once no latency_test_answer rows exist.)
-- alter table public.device_commands drop column if exists active_devices, drop column if exists rssi_dbm,
--   drop column if exists displayed_at, drop column if exists device_received_at, drop column if exists app_sent_at;
-- alter table public.sessions drop constraint if exists sessions_latency_test_type_check;
-- alter table public.sessions drop column if exists latency_test_type, drop column if exists is_test;
-- commit;
