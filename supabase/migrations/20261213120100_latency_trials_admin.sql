-- Migration 33: admin-only raw latency trials (Phase 3b, Latency screen)
--
-- Why: get_latency_stats gives the summary, but the raw-trials table and the
-- CSV export (Appendix E) need the rows themselves. Admins have no SELECT
-- policy on device_commands, sessions, session_words or devices of teachers'
-- learners, and once a test run ends its device is paired back, so even the
-- admin's own test commands become unreadable. These functions read the two
-- existing metric views as SECURITY DEFINER, admin only, with the same
-- filters as get_latency_stats.
--
-- Strictly additive: three new functions, their grants. Nothing existing is
-- changed (no view, policy, table, trigger or existing function is touched).
-- Read only: no function writes anything.
--
-- Learners appear only as their code (student_log_code), never by name.

begin;

-- One row per trial, as jsonb: every column of answer_timing_metrics, plus
-- device_code, student_code and trial_no (1, 2, … within its session, so per
-- device in a two-device run). Filters as in get_latency_stats:
--   from, to (created_at), device_id, session_id, is_test, test_type, active_devices
-- plus limit (default 5000, at most 20000). Oldest first.
create or replace function public.get_latency_answer_trials(p_filters jsonb default '{}'::jsonb)
returns setof jsonb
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
  v_limit  int         := least(greatest(coalesce((f->>'limit')::int, 5000), 1), 20000);
begin
  if not public.is_admin() then
    raise exception 'Only an admin can see this' using errcode = '42501';
  end if;

  return query
  select (to_jsonb(t) - 'student_id')
         || jsonb_build_object(
              'device_code',  d.device_code,
              'student_code', public.student_log_code(t.student_id),
              'trial_no',     row_number() over (partition by t.session_id order by t.created_at, t.id))
  from answer_timing_metrics t
  left join devices d on d.id = t.device_id
  where (v_from is null or t.created_at >= v_from)
    and (v_to is null or t.created_at < v_to)
    and (v_device is null or t.device_id = v_device)
    and (v_sess is null or t.session_id = v_sess)
    and (v_test is null or t.is_test = v_test)
    and (v_type is null or t.latency_test_type = v_type)
    and (v_active is null or t.active_devices = v_active)
  order by t.created_at, t.id
  limit v_limit;
end;
$$;

-- One row per word sent (display_chunk with a non-empty chunk; clears and
-- latency_test_answer commands are not trials), as jsonb: every column of
-- command_latency_metrics, plus device_code and trial_no. Same filters.
create or replace function public.get_latency_command_trials(p_filters jsonb default '{}'::jsonb)
returns setof jsonb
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
  v_limit  int         := least(greatest(coalesce((f->>'limit')::int, 5000), 1), 20000);
begin
  if not public.is_admin() then
    raise exception 'Only an admin can see this' using errcode = '42501';
  end if;

  return query
  select to_jsonb(t)
         || jsonb_build_object(
              'device_code', d.device_code,
              'trial_no',    row_number() over (partition by t.session_id order by t.created_at, t.command_id))
  from command_latency_metrics t
  left join devices d on d.id = t.device_id
  where t.command_type = 'display_chunk'
    and coalesce(t.chunk, '') <> ''
    and (v_from is null or t.created_at >= v_from)
    and (v_to is null or t.created_at < v_to)
    and (v_device is null or t.device_id = v_device)
    and (v_sess is null or t.session_id = v_sess)
    and (v_test is null or t.is_test = v_test)
    and (v_type is null or t.latency_test_type = v_type)
    and (v_active is null or t.active_devices = v_active)
  order by t.created_at, t.command_id
  limit v_limit;
end;
$$;

-- The test runs, newest first, for the Latency screen's run picker and for
-- finding a run the app never ended (ended_at is null). One row per test
-- session (= per device; a two-device run is two rows started together).
create or replace function public.get_latency_runs(p_limit int default 200)
returns table (session_id uuid, device_id uuid, device_code text, test_type text,
               session_name text, started_by uuid, started_at timestamptz,
               ended_at timestamptz, end_outcome text,
               word_trials int, answer_trials int, answer_results int,
               active_devices_min int, active_devices_max int)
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
  select r.session_id, r.device_id, d.device_code, s.latency_test_type, s.name,
         r.started_by, r.started_at, r.ended_at, r.end_outcome,
         (select count(*)::int from device_commands c
            where c.session_id = r.session_id and c.command_type = 'display_chunk'
              and coalesce(c.payload->>'chunk', '') <> ''),
         (select count(*)::int from answer_timings a where a.session_id = r.session_id),
         (select count(*)::int from answer_timings a where a.session_id = r.session_id and a.result is not null),
         (select min(x.n)::int from (
            select c.active_devices as n from device_commands c where c.session_id = r.session_id
            union all
            select a.active_devices from answer_timings a where a.session_id = r.session_id) x),
         (select max(x.n)::int from (
            select c.active_devices as n from device_commands c where c.session_id = r.session_id
            union all
            select a.active_devices from answer_timings a where a.session_id = r.session_id) x)
  from latency_test_runs r
  left join sessions s on s.id = r.session_id
  left join devices d on d.id = r.device_id
  order by r.started_at desc
  limit least(greatest(coalesce(p_limit, 200), 1), 1000);
end;
$$;

revoke execute on function public.get_latency_answer_trials(jsonb)  from public, anon;
revoke execute on function public.get_latency_command_trials(jsonb) from public, anon;
revoke execute on function public.get_latency_runs(int)             from public, anon;
grant  execute on function public.get_latency_answer_trials(jsonb)  to authenticated;
grant  execute on function public.get_latency_command_trials(jsonb) to authenticated;
grant  execute on function public.get_latency_runs(int)             to authenticated;

commit;

-- ── Check after running ──────────────────────────────────────────────────────
-- As a teacher: select public.get_latency_runs();              -- error 42501
-- As an admin:  select count(*) from public.get_latency_answer_trials('{}');
--               select count(*) from public.get_latency_command_trials('{"is_test": true}');
--               select * from public.get_latency_runs(5);
-- select has_function_privilege('anon', 'public.get_latency_runs(int)', 'execute');  -- false
