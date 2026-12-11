-- FairTest Migration 0005: First-Admin Onboarding Bypass & Teacher Class Enrollment RPC Hardening
-- Apply idempotently in Supabase Dashboard -> SQL Editor.

-- 0. Ensure prerequisite role/approval columns & bootstrap trigger guard exist (safe on pre-0001 DBs)
alter table public.profiles add column if not exists requested_role text not null default 'student';
alter table public.profiles drop constraint if exists profiles_requested_role_check;
alter table public.profiles add constraint profiles_requested_role_check check (requested_role in ('student', 'teacher'));

alter table public.profiles add column if not exists teacher_approval_status text not null default 'none';
alter table public.profiles drop constraint if exists profiles_teacher_approval_status_check;
alter table public.profiles add constraint profiles_teacher_approval_status_check check (teacher_approval_status in ('none', 'pending', 'approved', 'rejected'));

alter table public.profiles add column if not exists face_registered boolean not null default false;
alter table public.profiles add column if not exists face_descriptor_ready boolean not null default false;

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

drop trigger if exists trg_profiles_role_protection on public.profiles;
create trigger trg_profiles_role_protection
  before update on public.profiles
  for each row
  execute function public.enforce_profile_role_protection();

-- 1. Unblock any existing administrator or teacher row that lacks approved status / face readiness
do $$
begin
  perform set_config('fairtest.allow_role_bootstrap', '1', true);
  update public.profiles
  set teacher_approval_status = case
        when role in ('admin', 'teacher') then 'approved'
        else teacher_approval_status
      end,
      face_registered = case
        when role = 'admin' then true
        else face_registered
      end,
      updated_at = now()
  where (role in ('admin', 'teacher') and teacher_approval_status <> 'approved')
     or (role = 'admin' and face_registered = false);
end $$;

-- Drop any legacy overloads of onboarding/enrollment RPCs before recreating current signatures
do $$
declare
  r record;
begin
  for r in
    select p.oid::regprocedure::text as sig
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname = any (array['complete_user_onboarding', 'enroll_student_in_owned_class'])
  loop
    execute 'drop function if exists ' || r.sig;
  end loop;
end $$;

-- 2. Preserve existing administrator metadata in complete_user_onboarding
create or replace function public.complete_user_onboarding(
  p_name text,
  p_face_image_data text default '',
  p_face_descriptor jsonb default '[]'::jsonb,
  p_student_id text default '',
  p_session_id text default '',
  p_role text default 'student'
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_email text := '';
  v_existing public.profiles%rowtype;
  v_assigned_role text;
  v_requested_role text := case when lower(trim(coalesce(p_role, ''))) = 'teacher' then 'teacher' else 'student' end;
  v_approval_status text;
  v_has_descriptor boolean := (jsonb_typeof(coalesce(p_face_descriptor, '[]'::jsonb)) = 'array' and jsonb_array_length(coalesce(p_face_descriptor, '[]'::jsonb)) >= 64);
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  select lower(coalesce(email, '')) into v_email from auth.users where id = v_uid;

  if char_length(trim(coalesce(p_name, ''))) < 2 then
    raise exception 'Full name must be at least 2 characters';
  end if;

  perform pg_advisory_xact_lock(90210);

  select * into v_existing from public.profiles where id = v_uid;
  if found then
    v_assigned_role := v_existing.role;
    v_approval_status := case
      when v_existing.role in ('admin', 'teacher') then 'approved'
      when v_existing.teacher_approval_status in ('pending', 'rejected', 'approved') then v_existing.teacher_approval_status
      when v_requested_role = 'teacher' then 'pending'
      else 'none'
    end;
    v_requested_role := case
      when v_existing.role = 'admin' then v_existing.requested_role
      when v_existing.requested_role = 'teacher' or v_requested_role = 'teacher' then 'teacher'
      else 'student'
    end;
  else
    if not exists (select 1 from public.profiles) then
      v_assigned_role := 'admin';
      v_approval_status := 'approved';
    else
      v_assigned_role := 'student';
      v_approval_status := case when v_requested_role = 'teacher' then 'pending' else 'none' end;
    end if;
  end if;

  perform set_config('fairtest.allow_role_bootstrap', '1', true);

  insert into public.profiles (
    id, name, role, requested_role, teacher_approval_status, department, bio, preferences,
    face_registered, face_descriptor_ready,
    active_session_id, active_session_at, created_at, updated_at
  )
  values (
    v_uid,
    left(trim(p_name), 100),
    v_assigned_role,
    v_requested_role,
    v_approval_status,
    '',
    '',
    '{"email_notifications":true,"compact_tables":false,"high_contrast_timer":false,"timezone":"UTC","default_exam_duration":20,"default_max_violations":3}'::jsonb,
    true,
    v_has_descriptor,
    coalesce(p_session_id, ''),
    case when coalesce(p_session_id, '') <> '' then now() else null end,
    now(),
    now()
  )
  on conflict (id) do update set
    name = excluded.name,
    requested_role = excluded.requested_role,
    teacher_approval_status = excluded.teacher_approval_status,
    face_registered = true,
    face_descriptor_ready = excluded.face_descriptor_ready,
    active_session_id = case when coalesce(p_session_id, '') <> '' then excluded.active_session_id else public.profiles.active_session_id end,
    active_session_at = case when coalesce(p_session_id, '') <> '' then now() else public.profiles.active_session_at end,
    updated_at = now();

  insert into public.user_private_info (
    user_id, email, student_id, face_image_data, face_descriptor, face_registered_at, created_at, updated_at
  )
  values (
    v_uid,
    v_email,
    left(trim(coalesce(p_student_id, '')), 40),
    coalesce(p_face_image_data, ''),
    coalesce(p_face_descriptor, '[]'::jsonb),
    now(),
    now(),
    now()
  )
  on conflict (user_id) do update set
    email = case when v_email <> '' then v_email else public.user_private_info.email end,
    face_image_data = excluded.face_image_data,
    face_descriptor = excluded.face_descriptor,
    face_registered_at = now(),
    updated_at = now();

  return v_assigned_role;
end;
$$;

-- 3. Mark the initial bootstrap admin account ready immediately on auth signup
create or replace function public.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_email text := lower(trim(coalesce(new.email, '')));
  v_raw_name text := trim(coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name', ''));
  v_name text := left(coalesce(nullif(v_raw_name, ''), nullif(split_part(v_email, '@', 1), ''), 'User'), 100);
  v_requested_role text := case
    when lower(trim(coalesce(new.raw_user_meta_data ->> 'requested_role', ''))) = 'teacher' then 'teacher'
    else 'student'
  end;
  v_assigned_role text;
  v_approval_status text;
begin
  perform pg_advisory_xact_lock(90210);

  if not exists (select 1 from public.profiles) then
    v_assigned_role := 'admin';
    v_approval_status := 'approved';
  else
    v_assigned_role := 'student';
    v_approval_status := case when v_requested_role = 'teacher' then 'pending' else 'none' end;
  end if;

  perform set_config('fairtest.allow_role_bootstrap', '1', true);

  insert into public.profiles (
    id, name, role, requested_role, teacher_approval_status, department, bio, preferences,
    face_registered, face_descriptor_ready,
    active_session_id, active_session_at, created_at, updated_at
  )
  values (
    new.id,
    v_name,
    v_assigned_role,
    v_requested_role,
    v_approval_status,
    '',
    '',
    '{"email_notifications":true,"compact_tables":false,"high_contrast_timer":false,"timezone":"UTC","default_exam_duration":20,"default_max_violations":3}'::jsonb,
    v_assigned_role = 'admin',
    false,
    '',
    null,
    now(),
    now()
  )
  on conflict (id) do nothing;

  insert into public.user_private_info (
    user_id, email, student_id, face_image_data, face_descriptor, face_registered_at, created_at, updated_at
  )
  values (
    new.id,
    v_email,
    '',
    '',
    '[]'::jsonb,
    null,
    now(),
    now()
  )
  on conflict (user_id) do update set
    email = case when v_email <> '' then v_email else public.user_private_info.email end,
    updated_at = now();

  return new;
end;
$$;

-- 4. Verify class existence and exact row_count inside teacher enrollment RPC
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

create or replace function public.enroll_student_in_owned_class(
  p_class_id text,
  p_identifier text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_cls public.classes%rowtype;
  v_stu record;
  v_clean text := trim(coalesce(p_identifier, ''));
  v_enr_id text;
  v_inserted integer := 0;
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;
  if not public.owns_class(p_class_id) then
    raise exception 'You do not have permission to enroll students in this class';
  end if;
  if v_clean = '' then
    raise exception 'Student email, student ID, or user ID is required';
  end if;

  select * into v_cls from public.classes where id = p_class_id;
  if not found then
    raise exception 'CLASS_NOT_FOUND';
  end if;

  select p.id, p.name, p.department
  into v_stu
  from public.profiles p
  left join public.user_private_info u on u.user_id = p.id
  where p.role = 'student'
    and (
      p.id::text = v_clean
      or lower(u.email) = lower(v_clean)
      or lower(u.student_id) = lower(v_clean)
    )
  limit 1;

  if not found then
    return jsonb_build_object('ok', false, 'added', false);
  end if;

  v_enr_id := v_cls.id || '_' || v_stu.id::text;
  insert into public.class_enrollments (
    id, class_id, class_name, subject, section, teacher_name, join_code,
    student_uid, student_name, student_department, enrolled_by
  )
  values (
    v_enr_id, v_cls.id, v_cls.name, v_cls.subject, v_cls.section, v_cls.teacher_name,
    v_cls.join_code, v_stu.id, v_stu.name, v_stu.department, v_uid
  )
  on conflict (class_id, student_uid) do nothing;

  get diagnostics v_inserted = row_count;
  return jsonb_build_object('ok', true, 'added', v_inserted > 0, 'student_uid', v_stu.id);
end;
$$;

revoke all on function public.handle_new_auth_user() from public, anon, authenticated;
revoke all on function public.complete_user_onboarding(text, text, jsonb, text, text, text) from public, anon;
revoke all on function public.enroll_student_in_owned_class(text, text) from public, anon;

grant execute on function public.complete_user_onboarding(text, text, jsonb, text, text, text) to authenticated;
grant execute on function public.enroll_student_in_owned_class(text, text) to authenticated;
