-- =============================================================================
-- FairTest Phase 0 RLS & RPC Attack Verification Suite (Non-Destructive)
-- =============================================================================
-- Wraps all checks in BEGIN ... ROLLBACK so it leaves zero permanent changes.
-- Safe to run against a local or Supabase branch Postgres instance.
-- =============================================================================

begin;

do $$
declare
  v_bad_funcs text[];
  v_unscoped_policies text[];
begin
  -- F8 check: zero SECURITY DEFINER functions in public callable by anon or PUBLIC
  select array_agg(p.proname order by p.proname)
  into v_bad_funcs
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public'
    and p.prosecdef = true
    and (
      has_function_privilege('anon', p.oid, 'EXECUTE')
      or has_function_privilege('public', p.oid, 'EXECUTE')
    );

  if coalesce(array_length(v_bad_funcs, 1), 0) > 0 then
    raise exception 'F8 FAIL: SECURITY DEFINER functions executable by anon/PUBLIC: %', v_bad_funcs;
  end if;

  -- F2 check: zero unscoped is_instructor() policies on sensitive tables
  -- (Only classes_insert and exams_write WITH CHECK or notifications_insert may mention is_instructor(),
  --  and even those pair it with created_by = auth.uid() / teacher_id = auth.uid() / owns_exam / teaches_student)
  select array_agg(tablename || '.' || policyname order by tablename, policyname)
  into v_unscoped_policies
  from pg_policies
  where schemaname = 'public'
    and tablename in ('attempts', 'attempt_violations', 'attempt_snapshots', 'exam_answer_keys', 'exam_secrets', 'exam_questions')
    and (
      coalesce(qual, '') ~ '\mis_instructor\s*\('
      or coalesce(with_check, '') ~ '\mis_instructor\s*\('
    );

  if coalesce(array_length(v_unscoped_policies, 1), 0) > 0 then
    raise exception 'F2 FAIL: Global is_instructor() found on scoped tables: %', v_unscoped_policies;
  end if;

  -- F3/F4 check: direct student INSERT/UPDATE policies must NOT exist on attempts / violations / snapshots
  if exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and (
        (tablename = 'attempts' and policyname = 'attempts_insert')
        or (tablename = 'attempt_violations' and policyname = 'violations_insert')
        or (tablename = 'attempt_snapshots' and policyname = 'snapshots_insert')
      )
  ) then
    raise exception 'F3/F4 FAIL: Direct student insert policy still present';
  end if;

  -- F5 check: timestamp columns must be timestamptz (not text)
  if exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and (
        (table_name = 'exams' and column_name in ('start_time', 'end_time'))
        or (table_name = 'attempts' and column_name in ('start_time', 'submit_time', 'reviewed_at', 'retake_granted_at'))
        or (table_name in ('attempt_violations', 'attempt_snapshots') and column_name = 'retention_expires_at')
      )
      and data_type <> 'timestamp with time zone'
  ) then
    raise exception 'F5 FAIL: Found non-timestamptz exam/attempt/retention column';
  end if;

  -- F1 check: teacher approval columns exist
  if not exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'profiles'
      and column_name = 'teacher_approval_status'
  ) then
    raise exception 'F1 FAIL: profiles.teacher_approval_status missing';
  end if;
  -- Bulk reset removal check: admin_reset_full_database must not exist, and purge_expired_evidence must not be callable by authenticated users
  if exists (
    select 1
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname = 'admin_reset_full_database'
  ) then
    raise exception 'BULK_REMOVE FAIL: admin_reset_full_database still exists';
  end if;

  if exists (
    select 1
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname = 'purge_expired_evidence'
      and has_function_privilege('authenticated', p.oid, 'EXECUTE')
  ) then
    raise exception 'BULK_REMOVE FAIL: purge_expired_evidence must not be executable by authenticated role';
  end if;
end $$;

-- Verify all expected RLS/RPC functions exist
select
  p.proname as function_name,
  p.prosecdef as security_definer,
  has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
  has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in (
    'owns_class',
    'owns_exam',
    'owns_attempt',
    'teaches_student',
    'admin_review_teacher_request',
    'start_attempt',
    'save_answers',
    'log_violation',
    'submit_attempt',
    'heartbeat_attempt',
    'enroll_student_in_owned_class',
    'list_owned_recipient_emails',
    'purge_expired_evidence',
    'seed_demo_student_activity'
  )
order by p.proname;

rollback;
