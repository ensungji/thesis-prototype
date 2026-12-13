-- Migration 32: private Storage bucket for latency test clips (firmware v8.0)
--
-- The admin uploads short WAV clips (16 kHz mono 16-bit PCM, at most 5 s) for
-- Latency Test Mode. A latency_test_answer command carries a signed URL; the
-- device downloads the clip once, caches it, and streams it to grade-answer.
--
-- Strictly additive:
--   - one new row in storage.buckets ('latency-clips', private)
--   - two new policies on storage.objects, both limited to this bucket
-- Nothing existing is changed. No UPDATE / DELETE policy: an admin replaces
-- a clip by uploading it under a new name (the device caches by clip id).
-- Signed URLs are made by an admin (needs SELECT); the device only uses the
-- signed URL, which needs no policy.
--
-- Limits: 512 KB per file (a 5 s clip is 160 KB + header), WAV only.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('latency-clips', 'latency-clips', false, 524288, array['audio/wav', 'audio/x-wav', 'audio/wave'])
on conflict (id) do nothing;

create policy "Admins upload latency clips"
  on storage.objects
  for insert
  to authenticated
  with check (bucket_id = 'latency-clips' and public.is_admin());

create policy "Admins read latency clips"
  on storage.objects
  for select
  to authenticated
  using (bucket_id = 'latency-clips' and public.is_admin());

-- ── Check (expect: 1 private bucket, 2 policies) ─────────────────────────────
--   select id, public, file_size_limit, allowed_mime_types from storage.buckets where id = 'latency-clips';
--   select policyname, cmd from pg_policies
--   where schemaname = 'storage' and tablename = 'objects' and policyname like '%latency clips%';
--
-- ── ROLLBACK (only once the bucket is empty) ─────────────────────────────────
-- drop policy if exists "Admins upload latency clips" on storage.objects;
-- drop policy if exists "Admins read latency clips" on storage.objects;
-- delete from storage.buckets where id = 'latency-clips';
