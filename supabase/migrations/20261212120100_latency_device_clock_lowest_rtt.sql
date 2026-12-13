-- Migration 31: latency_device_clock() picks the most accurate clock sync.
--
-- Change to an EXISTING object (approved 2026-12-12): CREATE OR REPLACE of
-- public.latency_device_clock(uuid, timestamptz), a read-only helper added in
-- migration 30. Same signature, same return columns, same grants. No table,
-- row or policy changes.
--
-- Why: migration 30 chose the sync nearest in time to p_at. A device's first
-- sync after boot can have a long round trip (cold TLS: 2959 ms in the
-- 2026-12-11 test, so ± 1480 ms error), and it was chosen over a warm sync
-- with a 322 ms round trip (± 161 ms). The offset's error is at most rtt / 2,
-- so the lowest round trip is the best offset.
--
-- Now, within the same ± 6 h window: lowest rtt_ms first, then nearest in
-- time. A sync with rtt_ms > 1000 is therefore used only when no sync with a
-- lower round trip exists in the window.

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
  order by c.rtt_ms asc nulls last,
           abs(extract(epoch from (c.t1_server - p_at)))
  limit 1
$$;

-- CREATE OR REPLACE keeps the existing grants from migration 30
-- (execute: authenticated, service_role; revoked from public, anon).

-- Rollback (restores the migration 30 body: nearest in time only):
-- create or replace function public.latency_device_clock(p_device uuid, p_at timestamptz)
-- returns table (offset_ms double precision, rtt_ms double precision)
-- language sql stable security definer set search_path = public
-- as $$
--   select c.offset_ms, c.rtt_ms
--   from public.device_clock_syncs c
--   where c.source = 'device' and c.device_id = p_device
--     and c.t1_server between p_at - interval '6 hours' and p_at + interval '6 hours'
--   order by abs(extract(epoch from (c.t1_server - p_at)))
--   limit 1
-- $$;
