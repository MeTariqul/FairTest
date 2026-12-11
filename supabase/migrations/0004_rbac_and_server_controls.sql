-- FairTest Migration 0004: Strict Role-Based Access Hardening & Admin Server Management
-- Apply idempotently in Supabase Dashboard -> SQL Editor.

-- ---------------------------------------------------------------------------
-- 0. Idempotent Column Prerequisites (for pre-0001 schemas)
-- ---------------------------------------------------------------------------
alter table public.profiles add column if not exists requested_role text not null default 'student';
alter table public.profiles drop constraint if exists profiles_requested_role_check;
alter table public.profiles add constraint profiles_requested_role_check check (requested_role in ('student', 'teacher'));

alter table public.profiles add column if not exists teacher_approval_status text not null default 'none';
alter table public.profiles drop constraint if exists profiles_teacher_approval_status_check;
alter table public.profiles add constraint profiles_teacher_approval_status_check check (teacher_approval_status in ('none', 'pending', 'approved', 'rejected'));

alter table public.profiles add column if not exists active_session_id text not null default '';
alter table public.profiles add column if not exists active_session_at timestamptz;
alter table public.attempt_violations add column if not exists retention_expires_at timestamptz;
alter table public.attempt_snapshots add column if not exists retention_expires_at timestamptz;

-- ---------------------------------------------------------------------------
-- 1. Global Server Settings Table (Admin-managed runtime policy)
-- ---------------------------------------------------------------------------
create table if not exists public.system_settings (
  id text primary key default 'global' check (id = 'global'),
  maintenance_mode boolean not null default false,
  maintenance_message text not null default 'Scheduled server maintenance is active. New exam sessions and signups are temporarily paused.',
  allow_public_registration boolean not null default true,
  allow_teacher_requests boolean not null default true,
  enforce_single_student_session boolean not null default true,
  evidence_retention_days integer not null default 30 check (evidence_retention_days between 7 and 365),
  mail_daily_quota_limit integer not null default 200 check (mail_daily_quota_limit between 10 and 2000),
  mail_rate_limit_per_minute integer not null default 5 check (mail_rate_limit_per_minute between 1 and 60),
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now()
);

insert into public.system_settings (id)
values ('global')
on conflict (id) do nothing;

alter table public.system_settings enable row level security;

drop policy if exists "system_settings_select" on public.system_settings;
create policy "system_settings_select" on public.system_settings
  for select to authenticated
  using (public.is_admin());

drop policy if exists "system_settings_write" on public.system_settings;
create policy "system_settings_write" on public.system_settings
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

-- Non-sensitive public server policy view for login/signup/maintenance banners
create or replace function public.get_public_server_policy()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (
      select jsonb_build_object(
        'maintenance_mode', s.maintenance_mode,
        'maintenance_message', s.maintenance_message,
        'allow_public_registration', s.allow_public_registration,
        'allow_teacher_requests', s.allow_teacher_requests,
        'enforce_single_student_session', s.enforce_single_student_session
      )
      from public.system_settings s
      where s.id = 'global'
      limit 1
    ),
    jsonb_build_object(
      'maintenance_mode', false,
      'maintenance_message', 'Scheduled server maintenance is active. New exam sessions and signups are temporarily paused.',
      'allow_public_registration', true,
      'allow_teacher_requests', true,
      'enforce_single_student_session', true
    )
  );
$$;

revoke all on function public.get_public_server_policy() from public;
grant execute on function public.get_public_server_policy() to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Harden Role & Last-Admin Protections
-- ---------------------------------------------------------------------------
create or replace function public.enforce_profile_role_protection()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_other_admins integer := 0;
begin
  if current_setting('fairtest.allow_role_bootstrap', true) = '1' then
    return new;
  end if;

  if not public.is_admin() then
    if new.role is distinct from old.role
       or new.requested_role is distinct from old.requested_role
       or new.teacher_approval_status is distinct from old.teacher_approval_status then
      raise exception 'Only administrators may modify account roles or teacher approval status';
    end if;
    return new;
  end if;

  if new.id = auth.uid() and new.role is distinct from old.role then
    raise exception 'Administrators cannot modify their own role';
  end if;

  if old.role = 'admin' and new.role is distinct from 'admin' then
    select count(*) into v_other_admins
    from public.profiles
    where role = 'admin' and id <> old.id;

    if v_other_admins = 0 then
      raise exception 'Cannot demote the last remaining administrator account';
    end if;
  end if;

  return new;
end;
$$;

create or replace function public.admin_update_user_role(
  p_target_user_id uuid,
  p_role text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_target public.profiles%rowtype;
  v_next_role text := lower(trim(coalesce(p_role, '')));
  v_other_admins integer := 0;
  v_next_status text;
begin
  if v_uid is null or not public.is_admin() then
    raise exception 'Administrator access required';
  end if;
  if p_target_user_id is null then
    raise exception 'Target user ID is required';
  end if;
  if p_target_user_id = v_uid then
    raise exception 'You cannot change your own administrator role';
  end if;
  if v_next_role not in ('student', 'teacher', 'admin') then
    raise exception 'Invalid role value';
  end if;

  select * into v_target
  from public.profiles
  where id = p_target_user_id
  for update;

  if not found then
    raise exception 'User not found';
  end if;

  if v_target.role = 'admin' and v_next_role <> 'admin' then
    select count(*) into v_other_admins
    from public.profiles
    where role = 'admin' and id <> p_target_user_id;
    if v_other_admins = 0 then
      raise exception 'Cannot demote the last remaining administrator account';
    end if;
  end if;

  v_next_status := case
    when v_next_role in ('admin', 'teacher') then 'approved'
    when v_target.teacher_approval_status = 'approved' then 'none'
    else v_target.teacher_approval_status
  end;

  perform set_config('fairtest.allow_role_bootstrap', '1', true);

  update public.profiles
  set role = v_next_role,
      teacher_approval_status = v_next_status,
      updated_at = now()
  where id = p_target_user_id;

  return jsonb_build_object(
    'ok', true,
    'user_id', p_target_user_id,
    'role', v_next_role,
    'teacher_approval_status', v_next_status
  );
end;
$$;

create or replace function public.admin_delete_user(p_target_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_uid uuid := auth.uid();
  v_target_role text;
  v_other_admins integer := 0;
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  if public.current_user_role() <> 'admin' then
    raise exception 'Administrator access required';
  end if;

  if p_target_user_id is null then
    raise exception 'Target user ID is required';
  end if;

  if p_target_user_id = v_uid then
    raise exception 'Cannot delete your own active admin account';
  end if;

  select role into v_target_role from public.profiles where id = p_target_user_id;
  if v_target_role = 'admin' then
    select count(*) into v_other_admins
    from public.profiles
    where role = 'admin' and id <> p_target_user_id;
    if v_other_admins = 0 then
      raise exception 'Cannot delete the last remaining administrator account';
    end if;
  end if;

  delete from public.profiles where id = p_target_user_id;
  delete from auth.users where id = p_target_user_id;

  return true;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Restrict Exam Class Assignments to Owned Classes for Teachers
-- ---------------------------------------------------------------------------
create or replace function public.owns_class(p_class_id text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select auth.uid() is not null and (
    public.is_admin()
    or (
      public.is_instructor()
      and exists (
        select 1 from public.classes c
        where c.id = p_class_id and c.teacher_id = auth.uid()
      )
    )
  );
$$;

create or replace function public.enforce_exam_class_ownership()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cid text;
begin
  if auth.uid() is null or public.is_admin() then
    return new;
  end if;

  if not public.is_instructor() then
    raise exception 'Instructor access required';
  end if;

  if jsonb_typeof(coalesce(new.assigned_class_ids, '[]'::jsonb)) <> 'array' then
    raise exception 'assigned_class_ids must be a JSON array';
  end if;

  for v_cid in
    select jsonb_array_elements_text(coalesce(new.assigned_class_ids, '[]'::jsonb))
  loop
    if not public.owns_class(v_cid) then
      raise exception 'Teachers can only assign exams to classes they own (%)', v_cid;
    end if;
  end loop;

  return new;
end;
$$;

drop trigger if exists trg_exams_class_ownership on public.exams;
create trigger trg_exams_class_ownership
  before insert or update on public.exams
  for each row
  execute function public.enforce_exam_class_ownership();

revoke all on function public.enforce_exam_class_ownership() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. Prevent Audit Log Role Spoofing
-- ---------------------------------------------------------------------------
drop policy if exists "audit_logs_insert" on public.audit_logs;
create policy "audit_logs_insert" on public.audit_logs
  for insert to authenticated
  with check (
    auth.uid() is not null
    and actor_id = auth.uid()
    and actor_role = public.current_user_role()
    and (
      public.is_admin()
      or (
        public.current_user_role() = 'teacher'
        and action in (
          'user_registered',
          'class_created',
          'class_updated',
          'class_deleted',
          'exam_created',
          'exam_updated',
          'exam_deleted',
          'results_published',
          'retake_granted',
          'retake_revoked',
          'attempt_retake_enabled',
          'attempt_retake_disabled',
          'attempt_reviewed',
          'mail_sent',
          'custom_mail_sent',
          'profile_updated'
        )
      )
      or (
        public.current_user_role() = 'student'
        and action in (
          'user_registered',
          'session_takeover',
          'attempt_started',
          'attempt_retake_started',
          'attempt_submitted',
          'class_joined',
          'profile_updated'
        )
      )
    )
  );

-- ---------------------------------------------------------------------------
-- 5. Admin Server Operations & Diagnostics RPCs
-- ---------------------------------------------------------------------------
create or replace function public.admin_revoke_all_student_sessions()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_count integer := 0;
begin
  if v_uid is null or not public.is_admin() then
    raise exception 'Administrator access required';
  end if;

  update public.profiles
  set active_session_id = '',
      active_session_at = null,
      updated_at = now()
  where role = 'student'
    and active_session_id <> '';

  get diagnostics v_count = row_count;

  return jsonb_build_object(
    'ok', true,
    'revoked_count', v_count
  );
end;
$$;

create or replace function public.admin_get_server_db_stats()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_total_users integer := 0;
  v_admins integer := 0;
  v_teachers integer := 0;
  v_students integer := 0;
  v_pending_teachers integer := 0;
  v_active_sessions integer := 0;
  v_classes integer := 0;
  v_exams integer := 0;
  v_attempts integer := 0;
  v_in_progress integer := 0;
  v_violations integer := 0;
  v_snapshots integer := 0;
  v_expired_snaps integer := 0;
  v_expired_viols integer := 0;
begin
  if v_uid is null or not public.is_admin() then
    raise exception 'Administrator access required';
  end if;

  select
    count(*),
    count(*) filter (where role = 'admin'),
    count(*) filter (where role = 'teacher'),
    count(*) filter (where role = 'student'),
    count(*) filter (where teacher_approval_status = 'pending'),
    count(*) filter (where role = 'student' and active_session_id <> '')
  into
    v_total_users,
    v_admins,
    v_teachers,
    v_students,
    v_pending_teachers,
    v_active_sessions
  from public.profiles;

  select count(*) into v_classes from public.classes;
  select count(*) into v_exams from public.exams;
  select
    count(*),
    count(*) filter (where status = 'in_progress')
  into v_attempts, v_in_progress
  from public.attempts;

  select
    count(*),
    count(*) filter (where retention_expires_at is not null and retention_expires_at <= now())
  into v_violations, v_expired_viols
  from public.attempt_violations;

  select
    count(*),
    count(*) filter (where retention_expires_at is not null and retention_expires_at <= now())
  into v_snapshots, v_expired_snaps
  from public.attempt_snapshots;

  return jsonb_build_object(
    'total_users', v_total_users,
    'admin_count', v_admins,
    'teacher_count', v_teachers,
    'student_count', v_students,
    'pending_teacher_requests', v_pending_teachers,
    'active_student_sessions', v_active_sessions,
    'total_classes', v_classes,
    'total_exams', v_exams,
    'total_attempts', v_attempts,
    'in_progress_attempts', v_in_progress,
    'total_violations', v_violations,
    'total_snapshots', v_snapshots,
    'expired_evidence_count', v_expired_snaps + v_expired_viols
  );
end;
$$;

revoke all on function public.admin_update_user_role(uuid, text) from public, anon;
revoke all on function public.admin_revoke_all_student_sessions() from public, anon;
revoke all on function public.admin_get_server_db_stats() from public, anon;

grant execute on function public.admin_update_user_role(uuid, text) to authenticated;
grant execute on function public.admin_revoke_all_student_sessions() to authenticated;
grant execute on function public.admin_get_server_db_stats() to authenticated;
