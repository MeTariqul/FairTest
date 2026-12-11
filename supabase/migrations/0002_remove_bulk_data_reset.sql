-- =============================================================================
-- Migration 0002: Remove Bulk / Full-Database Data Removal RPC Surface
-- =============================================================================
-- Idempotent migration. Drops public.admin_reset_full_database() completely
-- and revokes authenticated client access to public.purge_expired_evidence()
-- so no user or browser session can execute bulk data wipes.
-- Automated pg_cron retention (service/internal context only) remains intact.
-- =============================================================================

begin;

drop function if exists public.admin_reset_full_database();

create or replace function public.purge_expired_evidence(p_batch_limit integer default 5000)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_snaps integer := 0;
  v_viols integer := 0;
  v_limit integer := greatest(1, least(50000, coalesce(p_batch_limit, 5000)));
begin
  if auth.uid() is not null then
    raise exception 'Manual bulk evidence purge is disabled; automated retention schedule handles expiry';
  end if;

  with doomed as (
    select id from public.attempt_snapshots
    where retention_expires_at is not null and retention_expires_at <= now()
    limit v_limit
  )
  delete from public.attempt_snapshots s using doomed d where s.id = d.id;
  get diagnostics v_snaps = row_count;

  with doomed_v as (
    select id from public.attempt_violations
    where retention_expires_at is not null and retention_expires_at <= now()
    limit v_limit
  )
  delete from public.attempt_violations v using doomed_v d where v.id = d.id;
  get diagnostics v_viols = row_count;

  return jsonb_build_object(
    'ok', true,
    'purged_snapshots', v_snaps,
    'purged_violations', v_viols,
    'purged_count', v_snaps + v_viols
  );
end;
$$;

revoke all on function public.purge_expired_evidence(integer) from public, anon, authenticated;

commit;
