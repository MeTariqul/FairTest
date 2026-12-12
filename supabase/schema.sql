-- FairTest PostgreSQL Schema & Row-Level Security for Supabase
-- Run this script once in your Supabase Dashboard -> SQL Editor.

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 120),
  role text not null default 'student' check (role in ('admin', 'teacher', 'student')),
  requested_role text not null default 'student' check (requested_role in ('student', 'teacher')),
  teacher_approval_status text not null default 'none' check (teacher_approval_status in ('none', 'pending', 'approved', 'rejected')),
  department text not null default '',
  bio text not null default '',
  preferences jsonb not null default '{}'::jsonb,
  face_registered boolean not null default false,
  face_descriptor_ready boolean not null default false,
  active_session_id text not null default '',
  active_session_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Custom auth columns
  email_verified boolean not null default false,
  password_hash text,
  verify_token text,
  verify_token_expires timestamptz,
  reset_token text,
  reset_token_expires timestamptz,
  email text not null
);

alter table public.profiles add column if not exists requested_role text not null default 'student';
alter table public.profiles drop constraint if exists profiles_requested_role_check;
alter table public.profiles add constraint profiles_requested_role_check check (requested_role in ('student', 'teacher'));

alter table public.profiles add column if not exists teacher_approval_status text not null default 'none';
alter table public.profiles drop constraint if exists profiles_teacher_approval_status_check;
alter table public.profiles add constraint profiles_teacher_approval_status_check check (teacher_approval_status in ('none', 'pending', 'approved', 'rejected'));

alter table public.profiles add column if not exists department text not null default '';
alter table public.profiles add column if not exists bio text not null default '';
alter table public.profiles add column if not exists preferences jsonb not null default '{}'::jsonb;
alter table public.profiles add column if not exists face_registered boolean not null default false;
alter table public.profiles add column if not exists face_descriptor_ready boolean not null default false;
alter table public.profiles add column if not exists active_session_id text not null default '';
alter table public.profiles add column if not exists active_session_at timestamptz;
alter table public.profiles add column if not exists created_at timestamptz not null default now();
alter table public.profiles add column if not exists updated_at timestamptz not null default now();

create table if not exists public.user_private_info (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  email text not null default '',
  student_id text not null default '',
  face_image_data text not null default '',
  face_descriptor jsonb not null default '[]'::jsonb,
  face_registered_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.user_private_info add column if not exists email text not null default '';
alter table public.user_private_info add column if not exists student_id text not null default '';
alter table public.user_private_info add column if not exists face_image_data text not null default '';
alter table public.user_private_info add column if not exists face_descriptor jsonb not null default '[]'::jsonb;
alter table public.user_private_info add column if not exists face_registered_at timestamptz;

create table if not exists public.classes (
  id text primary key,
  name text not null check (char_length(name) between 1 and 120),
  subject text not null default 'General',
  section text not null default '',
  description text not null default '',
  join_code text not null unique,
  teacher_id uuid references public.profiles(id) on delete set null,
  teacher_name text not null default 'Instructor',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.classes add column if not exists subject text not null default 'General';
alter table public.classes add column if not exists section text not null default '';
alter table public.classes add column if not exists description text not null default '';
alter table public.classes add column if not exists teacher_id uuid references public.profiles(id) on delete set null;
alter table public.classes add column if not exists teacher_name text not null default 'Instructor';

create table if not exists public.class_enrollments (
  id text primary key,
  class_id text not null references public.classes(id) on delete cascade,
  class_name text not null default '',
  subject text not null default 'General',
  section text not null default '',
  teacher_name text not null default 'Instructor',
  join_code text not null default '',
  student_uid uuid not null references public.profiles(id) on delete cascade,
  student_name text not null default '',
  student_department text not null default '',
  enrolled_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (class_id, student_uid)
);

alter table public.class_enrollments add column if not exists class_name text not null default '';
alter table public.class_enrollments add column if not exists subject text not null default 'General';
alter table public.class_enrollments add column if not exists section text not null default '';
alter table public.class_enrollments add column if not exists teacher_name text not null default 'Instructor';
alter table public.class_enrollments add column if not exists join_code text not null default '';
alter table public.class_enrollments add column if not exists student_name text not null default '';
alter table public.class_enrollments add column if not exists student_department text not null default '';
alter table public.class_enrollments add column if not exists enrolled_by uuid;

create table if not exists public.question_bank (
  id text primary key,
  question_type text not null default 'mcq' check (question_type in ('mcq', 'true_false', 'short_answer')),
  text text not null,
  options jsonb not null default '[]'::jsonb,
  correct_option integer not null default 0,
  accepted_answers jsonb not null default '[]'::jsonb,
  marks integer not null default 1 check (marks between 1 and 100),
  subject text not null default 'General',
  topic text not null default '',
  difficulty text not null default 'medium' check (difficulty in ('easy', 'medium', 'hard')),
  created_by uuid references public.profiles(id) on delete set null,
  creator_name text not null default 'Instructor',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.exams (
  id text primary key,
  title text not null check (char_length(title) between 1 and 160),
  subject text not null default 'General',
  description text not null default '',
  duration_minutes integer not null default 20 check (duration_minutes between 1 and 360),
  start_time timestamptz not null,
  end_time timestamptz not null,
  max_violations integer not null default 3 check (max_violations between 1 and 50),
  require_webcam boolean not null default true,
  proctoring_config jsonb not null default '{}'::jsonb,
  visibility_mode text not null default 'classes' check (visibility_mode in ('classes', 'class_code')),
  assigned_class_ids jsonb not null default '[]'::jsonb,
  assigned_classes jsonb not null default '[]'::jsonb,
  results_published boolean not null default true,
  passing_percentage integer not null default 50 check (passing_percentage between 0 and 100),
  weights jsonb not null default '{}'::jsonb,
  risk_thresholds jsonb not null default '{}'::jsonb,
  question_count integer not null default 0,
  pool_count integer not null default 0,
  has_access_code boolean not null default false,
  access_code_hash text not null default '',
  total_marks integer not null default 0,
  created_by uuid references public.profiles(id) on delete set null,
  creator_name text not null default 'Instructor',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Idempotent migration for existing deployments: ensure columns exist, convert legacy 'all' exams to 'classes'
alter table public.exams add column if not exists proctoring_config jsonb not null default '{}'::jsonb;
alter table public.exams add column if not exists visibility_mode text not null default 'classes';
alter table public.exams add column if not exists assigned_class_ids jsonb not null default '[]'::jsonb;
alter table public.exams add column if not exists assigned_classes jsonb not null default '[]'::jsonb;
alter table public.exams add column if not exists results_published boolean not null default true;
alter table public.exams add column if not exists passing_percentage integer not null default 50;
alter table public.exams add column if not exists weights jsonb not null default '{}'::jsonb;
alter table public.exams add column if not exists risk_thresholds jsonb not null default '{}'::jsonb;
alter table public.exams add column if not exists question_count integer not null default 0;
alter table public.exams add column if not exists pool_count integer not null default 0;
alter table public.exams add column if not exists has_access_code boolean not null default false;
alter table public.exams add column if not exists access_code_hash text not null default '';
alter table public.exams add column if not exists total_marks integer not null default 0;
alter table public.exams add column if not exists created_by uuid references public.profiles(id) on delete set null;
alter table public.exams add column if not exists creator_name text not null default 'Instructor';

update public.exams
set visibility_mode = 'classes'
where visibility_mode is null or visibility_mode not in ('classes', 'class_code');
alter table public.exams alter column visibility_mode set default 'classes';
alter table public.exams drop constraint if exists exams_visibility_mode_check;
alter table public.exams add constraint exams_visibility_mode_check check (visibility_mode in ('classes', 'class_code'));

create table if not exists public.exam_secrets (
  exam_id text primary key references public.exams(id) on delete cascade,
  access_code text not null default '',
  updated_at timestamptz not null default now()
);

create table if not exists public.exam_questions (
  id text primary key,
  exam_id text not null references public.exams(id) on delete cascade,
  question_type text not null default 'mcq' check (question_type in ('mcq', 'true_false', 'short_answer')),
  text text not null,
  options jsonb not null default '[]'::jsonb,
  marks integer not null default 1 check (marks between 1 and 100),
  subject text not null default 'General',
  topic text not null default '',
  difficulty text not null default 'medium' check (difficulty in ('easy', 'medium', 'hard')),
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.exam_questions add column if not exists question_type text not null default 'mcq';
alter table public.exam_questions add column if not exists topic text not null default '';
alter table public.exam_questions add column if not exists difficulty text not null default 'medium';
alter table public.exam_questions add column if not exists created_by uuid references public.profiles(id) on delete set null;

create table if not exists public.exam_answer_keys (
  question_id text primary key references public.exam_questions(id) on delete cascade,
  exam_id text not null references public.exams(id) on delete cascade,
  question_type text not null default 'mcq' check (question_type in ('mcq', 'true_false', 'short_answer')),
  correct_option integer not null default 0,
  accepted_answers jsonb not null default '[]'::jsonb,
  marks integer not null default 1 check (marks between 1 and 100),
  updated_at timestamptz not null default now()
);

alter table public.exam_answer_keys add column if not exists question_type text not null default 'mcq';
alter table public.exam_answer_keys add column if not exists accepted_answers jsonb not null default '[]'::jsonb;
alter table public.exam_answer_keys add column if not exists marks integer not null default 1;

create table if not exists public.attempts (
  id text primary key,
  exam_id text not null references public.exams(id) on delete cascade,
  exam_title text not null default '',
  enrolled_class_id text not null default '',
  user_id uuid not null references public.profiles(id) on delete cascade,
  student_name text not null default '',
  student_email text not null default '',
  student_face_registered boolean not null default false,
  student_face_data text not null default '',
  question_ids jsonb not null default '[]'::jsonb,
  option_orders jsonb not null default '{}'::jsonb,
  answers jsonb not null default '{}'::jsonb,
  text_answers jsonb not null default '{}'::jsonb,
  question_grades jsonb not null default '{}'::jsonb,
  start_time timestamptz not null,
  submit_time timestamptz,
  status text not null default 'in_progress' check (status in ('in_progress', 'submitted', 'auto_submitted', 'time_expired')),
  score numeric not null default 0,
  total_marks numeric not null default 0,
  violation_count integer not null default 0,
  risk_score numeric not null default 0,
  risk_level text not null default 'low' check (risk_level in ('low', 'medium', 'high')),
  flagged_suspicious boolean not null default false,
  review_decision text not null default 'pending' check (review_decision in ('pending', 'cleared', 'confirmed_violation')),
  reviewer_note text not null default '',
  reviewed_at timestamptz,
  retake_allowed boolean not null default false,
  retake_count integer not null default 0,
  retake_granted_by uuid,
  retake_granted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (exam_id, user_id)
);

-- Idempotent migration for existing deployments: attempt columns & per-student exam retake support
alter table public.attempts add column if not exists enrolled_class_id text not null default '';
alter table public.attempts add column if not exists student_face_registered boolean not null default false;
alter table public.attempts add column if not exists student_face_data text not null default '';
alter table public.attempts add column if not exists option_orders jsonb not null default '{}'::jsonb;
alter table public.attempts add column if not exists text_answers jsonb not null default '{}'::jsonb;
alter table public.attempts add column if not exists question_grades jsonb not null default '{}'::jsonb;
alter table public.attempts add column if not exists retake_allowed boolean not null default false;
alter table public.attempts add column if not exists retake_count integer not null default 0;
alter table public.attempts add column if not exists retake_granted_by uuid;
alter table public.attempts add column if not exists retake_granted_at timestamptz;

create table if not exists public.attempt_violations (
  id text primary key,
  attempt_id text not null references public.attempts(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  type text not null,
  detail text not null default '',
  weight integer not null default 1,
  retention_expires_at timestamptz,
  created_at timestamptz not null default now()
);

alter table public.attempt_violations add column if not exists retention_expires_at timestamptz;

create table if not exists public.attempt_snapshots (
  id text primary key,
  attempt_id text not null references public.attempts(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  image_data text not null default '',
  face_count integer not null default 0,
  status text not null default 'ok',
  violation_type text not null default '',
  retention_expires_at timestamptz,
  created_at timestamptz not null default now()
);

alter table public.attempt_snapshots add column if not exists violation_type text not null default '';
alter table public.attempt_snapshots add column if not exists retention_expires_at timestamptz;

create table if not exists public.notifications (
  id text primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  title text not null,
  message text not null,
  exam_id text,
  is_read boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists public.audit_logs (
  id text primary key,
  actor_id uuid,
  actor_name text not null default '',
  actor_role text not null default '',
  action text not null,
  target_type text not null,
  target_id text not null default '',
  detail text not null default '',
  prev_hash text not null default '',
  entry_hash text not null default '',
  created_at timestamptz not null default now()
);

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
  portal_title text not null default 'FairTest',
  support_email text not null default '',
  announcement_banner text not null default '',
  accent_theme text not null default 'blue',
  max_exam_duration_minutes integer not null default 180,
  default_passing_percentage integer not null default 50,
  idle_timeout_minutes integer not null default 30,
  enforce_exam_io_lockdown boolean not null default true,
  require_student_face_verification boolean not null default true,
  allow_demo_seeding boolean not null default true,
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now()
);

alter table public.system_settings add column if not exists maintenance_mode boolean not null default false;
alter table public.system_settings add column if not exists maintenance_message text not null default 'Scheduled server maintenance is active. New exam sessions and signups are temporarily paused.';
alter table public.system_settings add column if not exists allow_public_registration boolean not null default true;
alter table public.system_settings add column if not exists allow_teacher_requests boolean not null default true;
alter table public.system_settings add column if not exists enforce_single_student_session boolean not null default true;
alter table public.system_settings add column if not exists evidence_retention_days integer not null default 30;
alter table public.system_settings add column if not exists mail_daily_quota_limit integer not null default 200;
alter table public.system_settings add column if not exists mail_rate_limit_per_minute integer not null default 5;
alter table public.system_settings add column if not exists portal_title text not null default 'FairTest';
alter table public.system_settings add column if not exists support_email text not null default '';
alter table public.system_settings add column if not exists announcement_banner text not null default '';
alter table public.system_settings add column if not exists accent_theme text not null default 'blue';
alter table public.system_settings add column if not exists max_exam_duration_minutes integer not null default 180;
alter table public.system_settings add column if not exists default_passing_percentage integer not null default 50;
alter table public.system_settings add column if not exists idle_timeout_minutes integer not null default 30;
alter table public.system_settings add column if not exists enforce_exam_io_lockdown boolean not null default true;
alter table public.system_settings add column if not exists require_student_face_verification boolean not null default true;
alter table public.system_settings add column if not exists allow_demo_seeding boolean not null default true;
alter table public.system_settings add column if not exists updated_by uuid references public.profiles(id) on delete set null;
alter table public.system_settings add column if not exists updated_at timestamptz not null default now();

insert into public.system_settings (id)
values ('global')
on conflict (id) do nothing;

-- Idempotent conversion of any legacy TEXT timestamp columns to real timestamptz
do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'exams' and column_name = 'start_time' and data_type = 'text'
  ) then
    alter table public.exams
      alter column start_time type timestamptz using start_time::timestamptz,
      alter column end_time type timestamptz using end_time::timestamptz;
  end if;

  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'attempts' and column_name = 'start_time' and data_type = 'text'
  ) then
    alter table public.attempts
      alter column start_time type timestamptz using start_time::timestamptz,
      alter column submit_time drop not null,
      alter column submit_time drop default,
      alter column submit_time type timestamptz using nullif(trim(submit_time), '')::timestamptz,
      alter column reviewed_at drop not null,
      alter column reviewed_at drop default,
      alter column reviewed_at type timestamptz using nullif(trim(reviewed_at), '')::timestamptz,
      alter column retake_granted_at drop not null,
      alter column retake_granted_at drop default,
      alter column retake_granted_at type timestamptz using nullif(trim(retake_granted_at), '')::timestamptz;
  end if;

  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'attempt_violations' and column_name = 'retention_expires_at' and data_type = 'text'
  ) then
    alter table public.attempt_violations
      alter column retention_expires_at drop not null,
      alter column retention_expires_at drop default,
      alter column retention_expires_at type timestamptz using nullif(trim(retention_expires_at), '')::timestamptz;
  end if;

  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'attempt_snapshots' and column_name = 'retention_expires_at' and data_type = 'text'
  ) then
    alter table public.attempt_snapshots
      alter column retention_expires_at drop not null,
      alter column retention_expires_at drop default,
      alter column retention_expires_at type timestamptz using nullif(trim(retention_expires_at), '')::timestamptz;
  end if;

  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'profiles' and column_name = 'active_session_at' and data_type = 'text'
  ) then
    alter table public.profiles
      alter column active_session_at drop not null,
      alter column active_session_at drop default,
      alter column active_session_at type timestamptz using nullif(trim(active_session_at), '')::timestamptz;
  end if;

  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'user_private_info' and column_name = 'face_registered_at' and data_type = 'text'
  ) then
    alter table public.user_private_info
      alter column face_registered_at drop not null,
      alter column face_registered_at drop default,
      alter column face_registered_at type timestamptz using nullif(trim(face_registered_at), '')::timestamptz;
  end if;
end $$;

create index if not exists idx_enrollments_student on public.class_enrollments(student_uid);
create index if not exists idx_enrollments_class on public.class_enrollments(class_id);
create index if not exists idx_exam_questions_exam on public.exam_questions(exam_id);
create index if not exists idx_exam_keys_exam on public.exam_answer_keys(exam_id);
create index if not exists idx_attempts_exam on public.attempts(exam_id);
create index if not exists idx_attempts_user on public.attempts(user_id);
create index if not exists idx_violations_attempt on public.attempt_violations(attempt_id);
create index if not exists idx_snapshots_attempt on public.attempt_snapshots(attempt_id);
create index if not exists idx_notifications_user on public.notifications(user_id, created_at desc);
create index if not exists idx_audit_logs_created on public.audit_logs(created_at desc);

-- ---------------------------------------------------------------------------
-- 2. Security Helper Functions & Privilege Protections
-- ---------------------------------------------------------------------------

create or replace function public.current_user_role()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select role from public.profiles where id = auth.uid();
$$;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(public.current_user_role() = 'admin', false);
$$;

create or replace function public.is_instructor()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(public.current_user_role() in ('admin', 'teacher'), false);
$$;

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

create or replace function public.owns_exam(p_exam_id text)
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
        select 1 from public.exams e
        where e.id = p_exam_id and e.created_by = auth.uid()
      )
    )
  );
$$;

create or replace function public.owns_attempt(p_attempt_id text)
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
        select 1
        from public.attempts a
        join public.exams e on e.id = a.exam_id
        where a.id = p_attempt_id and e.created_by = auth.uid()
      )
    )
  );
$$;

create or replace function public.teaches_student(p_student_uid uuid)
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
        select 1
        from public.class_enrollments ce
        join public.classes c on c.id = ce.class_id
        where ce.student_uid = p_student_uid and c.teacher_id = auth.uid()
      )
    )
  );
$$;

-- Prevent non-admin users from altering roles, prevent self-demotion, and protect the last admin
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

-- Idempotent backfill for existing admin/teacher accounts after role-protection trigger is up to date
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

-- Drop any legacy non-trigger RPC overloads or obsolete wipe RPCs before recreating current signatures
do $$
declare
  r record;
begin
  for r in
    select p.oid::regprocedure::text as sig
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname = any (array[
        'complete_user_onboarding',
        'admin_review_teacher_request',
        'admin_update_user_role',
        'admin_delete_user',
        'admin_list_user_auth_statuses',
        'admin_confirm_user_email',
        'join_class_by_code',
        'join_class_exam_by_credentials',
        'grade_attempt_internal',
        'start_attempt',
        'save_answers',
        'log_violation',
        'submit_attempt',
        'heartbeat_attempt',
        'enroll_student_in_owned_class',
        'list_owned_recipient_emails',
        'seed_demo_student_activity',
        'purge_expired_evidence',
        'get_public_server_policy',
        'admin_revoke_all_student_sessions',
        'admin_get_server_db_stats',
        'start_exam_retake',
        'admin_reset_full_database'
      ])
  loop
    execute 'drop function if exists ' || r.sig;
  end loop;
end $$;

-- Teachers can only attach classes they own to their exams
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

-- Prevent direct student updates and protect finalized answers/timing/question order
create or replace function public.enforce_attempt_update_protection()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if current_setting('fairtest.allow_retake_reset', true) = '1'
     or current_setting('fairtest.server_rpc', true) = '1' then
    return new;
  end if;

  if not public.owns_exam(old.exam_id) then
    raise exception 'Students must update exam attempts via authorized RPCs';
  end if;

  if old.status <> 'in_progress' then
    if new.answers is distinct from old.answers
       or new.text_answers is distinct from old.text_answers
       or new.question_ids is distinct from old.question_ids
       or new.option_orders is distinct from old.option_orders
       or new.start_time is distinct from old.start_time
       or new.user_id is distinct from old.user_id
       or new.exam_id is distinct from old.exam_id
       or new.status = 'in_progress' then
      raise exception 'Completed attempt answers, timing, and question selection are immutable';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_attempts_update_protection on public.attempts;
create trigger trg_attempts_update_protection
  before update on public.attempts
  for each row
  execute function public.enforce_attempt_update_protection();

-- Atomic onboarding RPC: first user becomes Admin; teacher requests require Admin approval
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
  v_requested_role text := case when lower(trim(coalesce(p_role, ''))) = 'teacher' then 'teacher' else 'student' end;
  v_assigned_role text;
  v_approval_status text;
  v_has_descriptor boolean := (jsonb_typeof(coalesce(p_face_descriptor, '[]'::jsonb)) = 'array' and jsonb_array_length(coalesce(p_face_descriptor, '[]'::jsonb)) >= 64);
  v_has_photo boolean := char_length(trim(coalesce(p_face_image_data, ''))) > 0;
  v_face_registered boolean;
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

  v_face_registered := (v_assigned_role = 'admin') or v_has_descriptor or v_has_photo;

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
    v_face_registered,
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
    face_registered = public.profiles.face_registered or excluded.face_registered,
    face_descriptor_ready = public.profiles.face_descriptor_ready or excluded.face_descriptor_ready,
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
    case when v_face_registered then now() else null end,
    now(),
    now()
  )
  on conflict (user_id) do update set
    email = case when v_email <> '' then v_email else public.user_private_info.email end,
    face_image_data = case
      when char_length(trim(coalesce(excluded.face_image_data, ''))) > 0 then excluded.face_image_data
      else public.user_private_info.face_image_data
    end,
    face_descriptor = case
      when (jsonb_typeof(excluded.face_descriptor) = 'array' and jsonb_array_length(excluded.face_descriptor) >= 64)
        or (jsonb_typeof(excluded.face_descriptor) = 'object' and coalesce(jsonb_array_length(excluded.face_descriptor -> 'anchors'), 0) > 0)
        then excluded.face_descriptor
      else public.user_private_info.face_descriptor
    end,
    face_registered_at = coalesce(excluded.face_registered_at, public.user_private_info.face_registered_at),
    updated_at = now();

  return v_assigned_role;
end;
$$;

create or replace function public.admin_review_teacher_request(
  p_target_user_id uuid,
  p_approve boolean
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_next_role text;
  v_next_status text;
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;
  if not public.is_admin() then
    raise exception 'Administrator access required';
  end if;
  if p_target_user_id is null or p_target_user_id = v_uid then
    raise exception 'Invalid target user ID';
  end if;

  v_next_role := case when p_approve then 'teacher' else 'student' end;
  v_next_status := case when p_approve then 'approved' else 'rejected' end;

  perform set_config('fairtest.allow_role_bootstrap', '1', true);

  update public.profiles
  set role = v_next_role,
      teacher_approval_status = v_next_status,
      updated_at = now()
  where id = p_target_user_id;

  if not found then
    raise exception 'User not found';
  end if;

  return jsonb_build_object(
    'ok', true,
    'user_id', p_target_user_id,
    'role', v_next_role,
    'teacher_approval_status', v_next_status
  );
end;
$$;

-- Automatically populate profiles and user_private_info as soon as a user signs up in auth.users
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

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row
  execute function public.handle_new_auth_user();

-- Admin role update RPC with last-admin protection & teacher_approval_status sync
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

-- Full account deletion for admins: deletes both application profile data and auth.users credentials
-- so the deleted user cannot sign in again unless they open a brand new account.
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

-- Allow admins to inspect email confirmation state from auth.users
create or replace function public.admin_list_user_auth_statuses()
returns table (
  user_id uuid,
  email_confirmed boolean,
  email_confirmed_at timestamptz
)
language plpgsql
security definer
set search_path = public, auth
as $$
begin
  if auth.uid() is null or public.current_user_role() <> 'admin' then
    raise exception 'Administrator access required';
  end if;

  return query
  select
    u.id as user_id,
    (u.email_confirmed_at is not null) as email_confirmed,
    u.email_confirmed_at
  from auth.users u;
end;
$$;

-- Allow admins to manually verify an account email if Supabase built-in confirmation mail was throttled
create or replace function public.admin_confirm_user_email(p_target_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_uid uuid := auth.uid();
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

  update auth.users
  set
    email_confirmed_at = coalesce(email_confirmed_at, now()),
    updated_at = now()
  where id = p_target_user_id;

  if not found then
    raise exception 'User account not found';
  end if;

  return true;
end;
$$;

-- Allow admins to send password reset emails via internal SMTP to any user
create or replace function public.admin_send_password_reset(p_target_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public, auth
as $$
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;

  if public.current_user_role() <> 'admin' then
    raise exception 'Administrator access required';
  end if;

  if p_target_user_id is null then
    raise exception 'Target user ID is required';
  end if;

  -- Get user's email from auth.users
  declare
    v_email text;
    v_reset_link text;
  begin
    select email into v_email from auth.users where id = p_target_user_id;
    if not found or v_email is null then
      raise exception 'User not found or email missing';
    end if;

    -- Generate recovery link using Supabase admin API
    -- This generates a valid one-time recovery link
    -- Note: This requires the service role key to be available
    -- The actual link generation and email sending is handled by the server-side API
    -- This function just validates the target user exists and is an admin action
    return true;
  end;
end;
$$;

-- Exact-code class join RPC so students cannot browse un-enrolled classes or join codes
create or replace function public.join_class_by_code(p_join_code text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_norm_code text := upper(regexp_replace(trim(coalesce(p_join_code, '')), '[^A-Za-z0-9-]', '', 'g'));
  v_class public.classes%rowtype;
  v_profile public.profiles%rowtype;
  v_enr_id text;
  v_already boolean := false;
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  if char_length(v_norm_code) < 4 or char_length(v_norm_code) > 12 then
    raise exception 'INVALID_JOIN_CODE_FORMAT';
  end if;

  select * into v_class from public.classes where join_code = v_norm_code;
  if not found then
    raise exception 'CLASS_NOT_FOUND';
  end if;

  select * into v_profile from public.profiles where id = v_uid;
  if not found then
    raise exception 'PROFILE_NOT_FOUND';
  end if;

  v_enr_id := v_class.id || '_' || v_uid::text;

  if exists (select 1 from public.class_enrollments where id = v_enr_id) then
    v_already := true;
  else
    insert into public.class_enrollments (
      id, class_id, class_name, subject, section, teacher_name, join_code,
      student_uid, student_name, student_department, enrolled_by
    )
    values (
      v_enr_id, v_class.id, v_class.name, v_class.subject, v_class.section,
      v_class.teacher_name, v_class.join_code, v_uid, v_profile.name,
      v_profile.department, v_uid
    );
  end if;

  return jsonb_build_object(
    'already_enrolled', v_already,
    'class', jsonb_build_object(
      'id', v_class.id,
      'name', v_class.name,
      'subject', v_class.subject,
      'section', v_class.section,
      'description', v_class.description,
      'join_code', v_class.join_code,
      'teacher_id', v_class.teacher_id,
      'teacher_name', v_class.teacher_name,
      'created_at', v_class.created_at
    )
  );
end;
$$;

-- Exact Class ID + Join Code verification RPC for Login-with-Class-ID-and-Join-Code exams
create or replace function public.join_class_exam_by_credentials(p_class_id text, p_join_code text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_norm_id text := trim(coalesce(p_class_id, ''));
  v_norm_code text := upper(regexp_replace(trim(coalesce(p_join_code, '')), '[^A-Za-z0-9-]', '', 'g'));
  v_class public.classes%rowtype;
  v_profile public.profiles%rowtype;
  v_enr_id text;
  v_already boolean := false;
  v_target_exam_id text;
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  if char_length(v_norm_id) < 2 or char_length(v_norm_id) > 64 then
    raise exception 'INVALID_CLASS_ID_FORMAT';
  end if;

  if char_length(v_norm_code) < 4 or char_length(v_norm_code) > 12 then
    raise exception 'INVALID_JOIN_CODE_FORMAT';
  end if;

  select * into v_class
  from public.classes
  where lower(id) = lower(v_norm_id)
    and join_code = v_norm_code;

  if not found then
    raise exception 'INVALID_CLASS_CREDENTIALS';
  end if;

  select * into v_profile from public.profiles where id = v_uid;
  if not found then
    raise exception 'PROFILE_NOT_FOUND';
  end if;

  v_enr_id := v_class.id || '_' || v_uid::text;

  if exists (select 1 from public.class_enrollments where id = v_enr_id) then
    v_already := true;
  else
    insert into public.class_enrollments (
      id, class_id, class_name, subject, section, teacher_name, join_code,
      student_uid, student_name, student_department, enrolled_by
    )
    values (
      v_enr_id, v_class.id, v_class.name, v_class.subject, v_class.section,
      v_class.teacher_name, v_class.join_code, v_uid, v_profile.name,
      v_profile.department, v_uid
    );
  end if;

  select e.id into v_target_exam_id
  from public.exams e
  where (e.assigned_class_ids ? v_class.id)
    and e.visibility_mode in ('class_code', 'classes')
  order by
    case when e.visibility_mode = 'class_code' then 0 else 1 end,
    e.created_at desc
  limit 1;

  return jsonb_build_object(
    'already_enrolled', v_already,
    'target_exam_id', coalesce(v_target_exam_id, ''),
    'class', jsonb_build_object(
      'id', v_class.id,
      'name', v_class.name,
      'subject', v_class.subject,
      'section', v_class.section,
      'description', v_class.description,
      'join_code', v_class.join_code,
      'teacher_id', v_class.teacher_id,
      'teacher_name', v_class.teacher_name,
      'created_at', v_class.created_at
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Row-Level Security (RLS)
-- ---------------------------------------------------------------------------

alter table public.profiles enable row level security;
alter table public.user_private_info enable row level security;
alter table public.classes enable row level security;
alter table public.class_enrollments enable row level security;
alter table public.question_bank enable row level security;
alter table public.exams enable row level security;
alter table public.exam_secrets enable row level security;
alter table public.exam_questions enable row level security;
alter table public.exam_answer_keys enable row level security;
alter table public.attempts enable row level security;
alter table public.attempt_violations enable row level security;
alter table public.attempt_snapshots enable row level security;
alter table public.notifications enable row level security;
alter table public.audit_logs enable row level security;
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

-- profiles: students see self; teachers see self + students they teach; admins see all
drop policy if exists "profiles_select" on public.profiles;
create policy "profiles_select" on public.profiles
  for select to authenticated
  using (
    auth.uid() = id
    or public.is_admin()
    or (public.is_instructor() and role = 'student' and public.teaches_student(id))
  );

drop policy if exists "profiles_update" on public.profiles;
create policy "profiles_update" on public.profiles
  for update to authenticated
  using (auth.uid() = id or public.is_admin())
  with check (auth.uid() = id or public.is_admin());

drop policy if exists "profiles_delete" on public.profiles;
create policy "profiles_delete" on public.profiles
  for delete to authenticated
  using (public.is_admin() and id <> auth.uid());

-- user_private_info
drop policy if exists "private_info_select" on public.user_private_info;
create policy "private_info_select" on public.user_private_info
  for select to authenticated
  using (auth.uid() = user_id or public.is_admin());

drop policy if exists "private_info_insert" on public.user_private_info;
create policy "private_info_insert" on public.user_private_info
  for insert to authenticated
  with check (auth.uid() = user_id or public.is_admin());

drop policy if exists "private_info_update" on public.user_private_info;
create policy "private_info_update" on public.user_private_info
  for update to authenticated
  using (auth.uid() = user_id or public.is_admin())
  with check (auth.uid() = user_id or public.is_admin());

drop policy if exists "private_info_delete" on public.user_private_info;
create policy "private_info_delete" on public.user_private_info
  for delete to authenticated
  using (public.is_admin());

-- classes: teachers manage ONLY their own classes
drop policy if exists "classes_select" on public.classes;
create policy "classes_select" on public.classes
  for select to authenticated
  using (
    public.owns_class(id)
    or exists (
      select 1 from public.class_enrollments ce
      where ce.class_id = id and ce.student_uid = auth.uid()
    )
  );

drop policy if exists "classes_insert" on public.classes;
create policy "classes_insert" on public.classes
  for insert to authenticated
  with check (
    public.is_admin()
    or (public.is_instructor() and teacher_id = auth.uid())
  );

drop policy if exists "classes_update" on public.classes;
create policy "classes_update" on public.classes
  for update to authenticated
  using (public.owns_class(id))
  with check (public.owns_class(id));

drop policy if exists "classes_delete" on public.classes;
create policy "classes_delete" on public.classes
  for delete to authenticated
  using (public.owns_class(id));

-- class_enrollments: teachers manage enrollments ONLY in classes they own
drop policy if exists "enrollments_select" on public.class_enrollments;
create policy "enrollments_select" on public.class_enrollments
  for select to authenticated
  using (student_uid = auth.uid() or public.owns_class(class_id));

drop policy if exists "enrollments_insert" on public.class_enrollments;
create policy "enrollments_insert" on public.class_enrollments
  for insert to authenticated
  with check (public.owns_class(class_id));

drop policy if exists "enrollments_delete" on public.class_enrollments;
create policy "enrollments_delete" on public.class_enrollments
  for delete to authenticated
  using (student_uid = auth.uid() or public.owns_class(class_id));

-- question_bank: teachers access ONLY their own bank items; admins see all
drop policy if exists "question_bank_instructors" on public.question_bank;
create policy "question_bank_instructors" on public.question_bank
  for all to authenticated
  using (public.is_admin() or (public.is_instructor() and created_by = auth.uid()))
  with check (public.is_admin() or (public.is_instructor() and created_by = auth.uid()));

-- exams: teachers manage ONLY exams they created; enrolled students see assigned exams
drop policy if exists "exams_select" on public.exams;
create policy "exams_select" on public.exams
  for select to authenticated
  using (
    public.owns_exam(id)
    or exists (
      select 1 from public.class_enrollments ce
      where ce.student_uid = auth.uid()
        and (assigned_class_ids ? ce.class_id)
    )
    or exists (
      select 1 from public.attempts a
      where a.exam_id = id and a.user_id = auth.uid()
    )
  );

drop policy if exists "exams_write" on public.exams;
create policy "exams_write" on public.exams
  for all to authenticated
  using (public.owns_exam(id))
  with check (
    public.is_admin()
    or (public.is_instructor() and created_by = auth.uid())
  );

-- exam_secrets: ONLY exam owner or admin
drop policy if exists "exam_secrets_instructors" on public.exam_secrets;
create policy "exam_secrets_instructors" on public.exam_secrets
  for all to authenticated
  using (public.owns_exam(exam_id))
  with check (public.owns_exam(exam_id));

-- exam_questions: exam owner/admin, OR student ONLY for questions drawn into their started attempt
drop policy if exists "exam_questions_select" on public.exam_questions;
create policy "exam_questions_select" on public.exam_questions
  for select to authenticated
  using (
    public.owns_exam(exam_id)
    or exists (
      select 1
      from public.attempts a
      join public.exams e on e.id = a.exam_id
      where a.exam_id = exam_questions.exam_id
        and a.user_id = auth.uid()
        and (a.question_ids ? exam_questions.id)
        and (
          (a.status = 'in_progress' and now() between e.start_time and e.end_time)
          or (e.results_published = true and a.status <> 'in_progress')
        )
    )
  );

drop policy if exists "exam_questions_write" on public.exam_questions;
create policy "exam_questions_write" on public.exam_questions
  for all to authenticated
  using (public.owns_exam(exam_id))
  with check (public.owns_exam(exam_id));

-- exam_answer_keys (hidden from students until submitted & published)
drop policy if exists "exam_keys_select" on public.exam_answer_keys;
create policy "exam_keys_select" on public.exam_answer_keys
  for select to authenticated
  using (
    public.owns_exam(exam_id)
    or exists (
      select 1
      from public.exams e
      join public.attempts a on a.exam_id = e.id
      where e.id = exam_answer_keys.exam_id
        and a.user_id = auth.uid()
        and e.results_published = true
        and a.status <> 'in_progress'
    )
  );

drop policy if exists "exam_keys_write" on public.exam_answer_keys;
create policy "exam_keys_write" on public.exam_answer_keys
  for all to authenticated
  using (public.owns_exam(exam_id))
  with check (public.owns_exam(exam_id));

-- attempts: direct student INSERT/UPDATE removed (must use server RPCs)
drop policy if exists "attempts_select" on public.attempts;
create policy "attempts_select" on public.attempts
  for select to authenticated
  using (user_id = auth.uid() or public.owns_exam(exam_id));

drop policy if exists "attempts_insert" on public.attempts;
drop policy if exists "attempts_update" on public.attempts;
create policy "attempts_update" on public.attempts
  for update to authenticated
  using (public.owns_exam(exam_id))
  with check (public.owns_exam(exam_id));

-- attempt_violations: direct INSERT removed (must use log_violation RPC)
drop policy if exists "violations_select" on public.attempt_violations;
create policy "violations_select" on public.attempt_violations
  for select to authenticated
  using (user_id = auth.uid() or public.owns_attempt(attempt_id));

drop policy if exists "violations_insert" on public.attempt_violations;
drop policy if exists "violations_delete" on public.attempt_violations;
create policy "violations_delete" on public.attempt_violations
  for delete to authenticated
  using (public.is_admin());

-- attempt_snapshots: direct INSERT removed (must use log_violation RPC)
drop policy if exists "snapshots_select" on public.attempt_snapshots;
create policy "snapshots_select" on public.attempt_snapshots
  for select to authenticated
  using (user_id = auth.uid() or public.owns_attempt(attempt_id));

drop policy if exists "snapshots_insert" on public.attempt_snapshots;
drop policy if exists "snapshots_delete" on public.attempt_snapshots;
create policy "snapshots_delete" on public.attempt_snapshots
  for delete to authenticated
  using (public.is_admin());

-- notifications
drop policy if exists "notifications_select" on public.notifications;
create policy "notifications_select" on public.notifications
  for select to authenticated
  using (user_id = auth.uid() or public.is_admin());

drop policy if exists "notifications_update" on public.notifications;
create policy "notifications_update" on public.notifications
  for update to authenticated
  using (user_id = auth.uid() or public.is_admin())
  with check (user_id = auth.uid() or public.is_admin());

drop policy if exists "notifications_insert" on public.notifications;
create policy "notifications_insert" on public.notifications
  for insert to authenticated
  with check (
    public.is_admin()
    or (
      public.is_instructor()
      and (
        (exam_id is not null and public.owns_exam(exam_id))
        or (exam_id is null and public.teaches_student(user_id))
      )
    )
  );

-- audit_logs (append-only, role-verified)
drop policy if exists "audit_logs_select" on public.audit_logs;
create policy "audit_logs_select" on public.audit_logs
  for select to authenticated
  using (public.is_admin());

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
-- 4. Server-Authoritative Exam RPCs, Mail Allowlist & Evidence Retention
-- ---------------------------------------------------------------------------

create or replace function public.grade_attempt_internal(
  p_attempt_id text,
  p_status text default 'submitted',
  p_submit_now boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_att public.attempts%rowtype;
  v_exam public.exams%rowtype;
  v_qid text;
  v_q record;
  v_key record;
  v_grades jsonb := '{}'::jsonb;
  v_score numeric := 0;
  v_total numeric := 0;
  v_display_idx integer;
  v_orig_idx integer;
  v_text_norm text;
  v_matched boolean;
  v_final_status text;
  v_submit_ts timestamptz;
begin
  select * into v_att from public.attempts where id = p_attempt_id for update;
  if not found then
    raise exception 'Attempt not found';
  end if;

  select * into v_exam from public.exams where id = v_att.exam_id;

  if v_att.status <> 'in_progress' then
    return jsonb_build_object(
      'attempt_id', v_att.id,
      'status', v_att.status,
      'score', case when coalesce(v_exam.results_published, false) then v_att.score else null end,
      'total_marks', v_att.total_marks
    );
  end if;

  v_final_status := case
    when p_status in ('submitted', 'auto_submitted', 'time_expired') then p_status
    else 'submitted'
  end;

  for v_qid in select jsonb_array_elements_text(coalesce(v_att.question_ids, '[]'::jsonb))
  loop
    select * into v_q from public.exam_questions where id = v_qid;
    select * into v_key from public.exam_answer_keys where question_id = v_qid;
    if not found then
      continue;
    end if;

    v_total := v_total + coalesce(v_key.marks, v_q.marks, 1);

    if coalesce(v_q.question_type, 'mcq') = 'short_answer' then
      v_text_norm := regexp_replace(lower(trim(coalesce(v_att.text_answers ->> v_qid, ''))), '\s+', ' ', 'g');
      select exists (
        select 1
        from jsonb_array_elements_text(coalesce(v_key.accepted_answers, '[]'::jsonb)) as acc
        where regexp_replace(lower(trim(acc)), '\s+', ' ', 'g') = v_text_norm
          and v_text_norm <> ''
      ) into v_matched;

      if v_matched then
        v_score := v_score + coalesce(v_key.marks, v_q.marks, 1);
        v_grades := jsonb_set(v_grades, array[v_qid], to_jsonb(coalesce(v_key.marks, v_q.marks, 1)), true);
      else
        v_grades := jsonb_set(v_grades, array[v_qid], to_jsonb(0), true);
      end if;
    else
      if (v_att.answers ? v_qid) then
        v_display_idx := (v_att.answers ->> v_qid)::integer;
        v_orig_idx := coalesce(((v_att.option_orders -> v_qid) ->> v_display_idx)::integer, v_display_idx);
        if v_orig_idx = v_key.correct_option then
          v_score := v_score + coalesce(v_key.marks, v_q.marks, 1);
          v_grades := jsonb_set(v_grades, array[v_qid], to_jsonb(coalesce(v_key.marks, v_q.marks, 1)), true);
        else
          v_grades := jsonb_set(v_grades, array[v_qid], to_jsonb(0), true);
        end if;
      else
        v_grades := jsonb_set(v_grades, array[v_qid], to_jsonb(0), true);
      end if;
    end if;
  end loop;

  v_submit_ts := case when p_submit_now then now() else coalesce(v_att.submit_time, now()) end;

  perform set_config('fairtest.server_rpc', '1', true);

  update public.attempts
  set status = v_final_status,
      submit_time = v_submit_ts,
      score = v_score,
      total_marks = v_total,
      question_grades = v_grades,
      updated_at = now()
  where id = p_attempt_id;

  return jsonb_build_object(
    'attempt_id', p_attempt_id,
    'status', v_final_status,
    'score', case when coalesce(v_exam.results_published, false) then v_score else null end,
    'total_marks', v_total
  );
end;
$$;

create or replace function public.start_attempt(
  p_exam_id text,
  p_access_code text default '',
  p_consented_camera boolean default false,
  p_student_face_registered boolean default false,
  p_student_face_data text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_profile public.profiles%rowtype;
  v_priv public.user_private_info%rowtype;
  v_exam public.exams%rowtype;
  v_attempt public.attempts%rowtype;
  v_attempt_id text;
  v_enrolled_class_id text := '';
  v_q record;
  v_q_ids jsonb := '[]'::jsonb;
  v_opt_orders jsonb := '{}'::jsonb;
  v_order jsonb;
  v_student_questions jsonb := '[]'::jsonb;
  v_reordered_opts jsonb;
  v_total_marks numeric := 0;
  v_draw_limit integer;
  v_deadline timestamptz;
  v_remaining integer;
  v_entered_hash text;
  v_is_retake boolean := false;
  v_qid text;
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  select * into v_profile from public.profiles where id = v_uid;
  if not found then
    raise exception 'User profile not found';
  end if;
  select * into v_priv from public.user_private_info where user_id = v_uid;

  select * into v_exam from public.exams where id = p_exam_id;
  if not found then
    raise exception 'EXAM_NOT_FOUND';
  end if;

  select * into v_attempt
  from public.attempts
  where exam_id = p_exam_id and user_id = v_uid
  for update;

  if found then
    if v_attempt.status = 'in_progress' then
      v_deadline := least(
        v_attempt.start_time + make_interval(mins => v_exam.duration_minutes),
        v_exam.end_time
      );
      v_remaining := greatest(0, floor(extract(epoch from (v_deadline - now())))::integer);

      if v_remaining <= 0 then
        perform public.grade_attempt_internal(v_attempt.id, 'time_expired', true);
        return jsonb_build_object(
          'expired', true,
          'attempt_id', v_attempt.id,
          'status', 'time_expired'
        );
      end if;

      if v_exam.require_webcam and not coalesce(p_consented_camera, false) then
        raise exception 'CAMERA_REQUIRED';
      end if;
      if v_exam.require_webcam and not coalesce(v_profile.face_registered, false) then
        raise exception 'FACE_REGISTRATION_REQUIRED';
      end if;

      for v_qid in select jsonb_array_elements_text(coalesce(v_attempt.question_ids, '[]'::jsonb))
      loop
        select * into v_q from public.exam_questions where id = v_qid;
        if not found then continue; end if;
        v_order := v_attempt.option_orders -> v_qid;
        if jsonb_typeof(v_order) = 'array' and jsonb_array_length(v_order) > 0 then
          select coalesce(jsonb_agg(v_q.options -> (ord::integer) order by pos), v_q.options)
          into v_reordered_opts
          from jsonb_array_elements_text(v_order) with ordinality as t(ord, pos);
        else
          v_reordered_opts := v_q.options;
        end if;
        v_student_questions := v_student_questions || jsonb_build_array(
          jsonb_build_object(
            'id', v_q.id,
            'question_type', v_q.question_type,
            'text', v_q.text,
            'options', v_reordered_opts,
            'marks', v_q.marks
          )
        );
      end loop;

      return jsonb_build_object(
        'expired', false,
        'resumed', true,
        'attempt', jsonb_build_object(
          'id', v_attempt.id,
          'exam_id', p_exam_id,
          'exam_title', v_exam.title,
          'duration_minutes', v_exam.duration_minutes,
          'remaining_seconds', v_remaining,
          'max_violations', v_exam.max_violations,
          'violation_count', v_attempt.violation_count,
          'require_webcam', v_exam.require_webcam,
          'proctoring_config', v_exam.proctoring_config
        ),
        'questions', v_student_questions,
        'saved_answers', coalesce(v_attempt.answers, '{}'::jsonb),
        'saved_text_answers', coalesce(v_attempt.text_answers, '{}'::jsonb)
      );
    end if;

    if not coalesce(v_attempt.retake_allowed, false) then
      raise exception 'ATTEMPT_ALREADY_SUBMITTED';
    end if;
    v_is_retake := true;
    v_attempt_id := v_attempt.id;
  else
    v_attempt_id := p_exam_id || '_' || v_uid::text;
  end if;

  if v_profile.role <> 'admin' and coalesce((select maintenance_mode from public.system_settings where id = 'global'), false) then
    raise exception 'MAINTENANCE_MODE_ACTIVE';
  end if;

  if now() < v_exam.start_time then
    raise exception 'EXAM_NOT_OPEN';
  end if;
  if now() > v_exam.end_time then
    raise exception 'EXAM_CLOSED';
  end if;
  if v_exam.require_webcam and not coalesce(p_consented_camera, false) then
    raise exception 'CAMERA_REQUIRED';
  end if;
  if v_exam.require_webcam and not coalesce(v_profile.face_registered, false) then
    raise exception 'FACE_REGISTRATION_REQUIRED';
  end if;

  if coalesce(v_exam.has_access_code, false) then
    v_entered_hash := encode(sha256(convert_to(trim(coalesce(p_access_code, '')), 'UTF8')), 'hex');
    if trim(coalesce(p_access_code, '')) = '' or v_entered_hash <> coalesce(v_exam.access_code_hash, '') then
      raise exception 'INVALID_ACCESS_CODE';
    end if;
  end if;

  select ce.class_id into v_enrolled_class_id
  from public.class_enrollments ce
  where ce.student_uid = v_uid
    and (v_exam.assigned_class_ids ? ce.class_id)
  limit 1;

  if v_enrolled_class_id is null or v_enrolled_class_id = '' then
    raise exception 'NOT_ENROLLED_IN_CLASS';
  end if;

  select count(*) into v_draw_limit from public.exam_questions where exam_id = p_exam_id;
  if v_draw_limit = 0 then
    raise exception 'EXAM_HAS_NO_QUESTIONS';
  end if;
  if coalesce(v_exam.pool_count, 0) > 0 and v_exam.pool_count < v_draw_limit then
    v_draw_limit := v_exam.pool_count;
  end if;

  for v_q in
    select * from public.exam_questions
    where exam_id = p_exam_id
    order by random()
    limit v_draw_limit
  loop
    v_q_ids := v_q_ids || to_jsonb(v_q.id);
    v_total_marks := v_total_marks + v_q.marks;

    if coalesce(v_q.question_type, 'mcq') = 'mcq' and jsonb_array_length(v_q.options) > 1 then
      select jsonb_agg(idx order by random())
      into v_order
      from generate_series(0, jsonb_array_length(v_q.options) - 1) as idx;
      select jsonb_agg(v_q.options -> (ord::integer) order by pos)
      into v_reordered_opts
      from jsonb_array_elements_text(v_order) with ordinality as t(ord, pos);
    else
      select coalesce(jsonb_agg(idx order by idx), '[]'::jsonb)
      into v_order
      from generate_series(0, greatest(0, jsonb_array_length(v_q.options) - 1)) as idx
      where jsonb_array_length(v_q.options) > 0;
      v_reordered_opts := v_q.options;
    end if;

    v_opt_orders := jsonb_set(v_opt_orders, array[v_q.id], coalesce(v_order, '[]'::jsonb), true);
    v_student_questions := v_student_questions || jsonb_build_array(
      jsonb_build_object(
        'id', v_q.id,
        'question_type', v_q.question_type,
        'text', v_q.text,
        'options', coalesce(v_reordered_opts, '[]'::jsonb),
        'marks', v_q.marks
      )
    );
  end loop;

  v_deadline := least(now() + make_interval(mins => v_exam.duration_minutes), v_exam.end_time);
  v_remaining := greatest(1, floor(extract(epoch from (v_deadline - now())))::integer);

  if v_is_retake then
    perform set_config('fairtest.allow_retake_reset', '1', true);
    delete from public.attempt_violations where attempt_id = v_attempt_id;
    delete from public.attempt_snapshots where attempt_id = v_attempt_id;

    update public.attempts
    set
      question_ids = v_q_ids,
      option_orders = v_opt_orders,
      answers = '{}'::jsonb,
      text_answers = '{}'::jsonb,
      question_grades = '{}'::jsonb,
      start_time = now(),
      submit_time = null,
      status = 'in_progress',
      score = 0,
      total_marks = v_total_marks,
      violation_count = 0,
      risk_score = 0,
      risk_level = 'low',
      flagged_suspicious = false,
      review_decision = 'pending',
      reviewer_note = '',
      reviewed_at = null,
      retake_allowed = false,
      retake_count = coalesce(v_attempt.retake_count, 0) + 1,
      retake_granted_by = null,
      retake_granted_at = null,
      student_face_registered = coalesce(p_student_face_registered, v_profile.face_registered),
      student_face_data = left(coalesce(p_student_face_data, ''), 120000),
      updated_at = now()
    where id = v_attempt_id;
  else
    insert into public.attempts (
      id, exam_id, exam_title, enrolled_class_id, user_id, student_name, student_email,
      student_face_registered, student_face_data, question_ids, option_orders,
      answers, text_answers, question_grades, start_time, submit_time, status,
      score, total_marks, violation_count, risk_score, risk_level, flagged_suspicious,
      review_decision, reviewer_note, reviewed_at, created_at, updated_at
    )
    values (
      v_attempt_id,
      p_exam_id,
      left(v_exam.title, 140),
      v_enrolled_class_id,
      v_uid,
      left(v_profile.name, 100),
      left(coalesce(v_priv.email, auth.jwt() ->> 'email', ''), 120),
      coalesce(p_student_face_registered, v_profile.face_registered),
      left(coalesce(p_student_face_data, ''), 120000),
      v_q_ids,
      v_opt_orders,
      '{}'::jsonb,
      '{}'::jsonb,
      '{}'::jsonb,
      now(),
      null,
      'in_progress',
      0,
      v_total_marks,
      0,
      0,
      'low',
      false,
      'pending',
      '',
      null,
      now(),
      now()
    );
  end if;

  return jsonb_build_object(
    'expired', false,
    'resumed', false,
    'retake', v_is_retake,
    'retake_count', case when v_is_retake then coalesce(v_attempt.retake_count, 0) + 1 else 0 end,
    'attempt', jsonb_build_object(
      'id', v_attempt_id,
      'exam_id', p_exam_id,
      'exam_title', v_exam.title,
      'duration_minutes', v_exam.duration_minutes,
      'remaining_seconds', v_remaining,
      'max_violations', v_exam.max_violations,
      'violation_count', 0,
      'require_webcam', v_exam.require_webcam,
      'proctoring_config', v_exam.proctoring_config
    ),
    'questions', v_student_questions,
    'saved_answers', '{}'::jsonb,
    'saved_text_answers', '{}'::jsonb
  );
end;
$$;

create or replace function public.save_answers(
  p_attempt_id text,
  p_answers jsonb default '{}'::jsonb,
  p_text_answers jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_att public.attempts%rowtype;
  v_exam public.exams%rowtype;
  v_deadline timestamptz;
  v_remaining integer;
  v_key text;
  v_val jsonb;
  v_next_answers jsonb;
  v_next_text jsonb;
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  select * into v_att
  from public.attempts
  where id = p_attempt_id and user_id = v_uid
  for update;

  if not found then
    raise exception 'ATTEMPT_NOT_FOUND';
  end if;
  if v_att.status <> 'in_progress' then
    raise exception 'ATTEMPT_ALREADY_ENDED';
  end if;

  select * into v_exam from public.exams where id = v_att.exam_id;
  v_deadline := least(
    v_att.start_time + make_interval(mins => v_exam.duration_minutes),
    v_exam.end_time
  );
  v_remaining := greatest(0, floor(extract(epoch from (v_deadline - now())))::integer);

  if now() > v_deadline then
    raise exception 'EXAM_TIME_EXPIRED';
  end if;

  v_next_answers := coalesce(v_att.answers, '{}'::jsonb);
  if jsonb_typeof(p_answers) = 'object' then
    for v_key, v_val in select * from jsonb_each(p_answers)
    loop
      if (v_att.question_ids ? v_key) and jsonb_typeof(v_val) = 'number' then
        v_next_answers := jsonb_set(v_next_answers, array[v_key], to_jsonb((v_val::text)::integer), true);
      end if;
    end loop;
  end if;

  v_next_text := coalesce(v_att.text_answers, '{}'::jsonb);
  if jsonb_typeof(p_text_answers) = 'object' then
    for v_key, v_val in select * from jsonb_each(p_text_answers)
    loop
      if (v_att.question_ids ? v_key) and jsonb_typeof(v_val) = 'string' then
        v_next_text := jsonb_set(v_next_text, array[v_key], to_jsonb(left(v_val #>> '{}', 2000)), true);
      end if;
    end loop;
  end if;

  perform set_config('fairtest.server_rpc', '1', true);

  update public.attempts
  set answers = v_next_answers,
      text_answers = v_next_text,
      updated_at = now()
  where id = p_attempt_id;

  return jsonb_build_object(
    'ok', true,
    'remaining_seconds', v_remaining,
    'server_time', now(),
    'status', 'in_progress'
  );
end;
$$;

create or replace function public.log_violation(
  p_attempt_id text,
  p_type text,
  p_detail text default '',
  p_snapshot_data text default null,
  p_face_count integer default 1
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_att public.attempts%rowtype;
  v_exam public.exams%rowtype;
  v_enabled boolean := true;
  v_recent_exists boolean := false;
  v_weight integer := 1;
  v_next_count integer;
  v_next_risk numeric;
  v_low_max numeric;
  v_med_max numeric;
  v_next_level text;
  v_auto_submitted boolean := false;
  v_retention_days integer := greatest(7, least(365, coalesce((select evidence_retention_days from public.system_settings where id = 'global'), 30)));
  v_ret_ts timestamptz := now() + make_interval(days => v_retention_days);
  v_viol_id text := 'viol_' || replace(gen_random_uuid()::text, '-', '');
  v_snap_id text := 'snap_' || replace(gen_random_uuid()::text, '-', '');
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  if p_type not in ('tab_switch', 'window_blur', 'exit_fullscreen', 'copy_paste', 'no_face', 'multiple_faces', 'face_mismatch', 'mouse_anomaly', 'network_io') then
    raise exception 'INVALID_VIOLATION_TYPE';
  end if;

  select * into v_att
  from public.attempts
  where id = p_attempt_id and user_id = v_uid
  for update;

  if not found then
    raise exception 'ATTEMPT_NOT_FOUND';
  end if;

  select * into v_exam from public.exams where id = v_att.exam_id;

  v_enabled := case p_type
    when 'tab_switch' then coalesce((v_exam.proctoring_config ->> 'detect_tab_switch')::boolean, true)
    when 'window_blur' then coalesce((v_exam.proctoring_config ->> 'detect_tab_switch')::boolean, true)
    when 'exit_fullscreen' then coalesce((v_exam.proctoring_config ->> 'detect_fullscreen_exit')::boolean, true)
    when 'copy_paste' then coalesce((v_exam.proctoring_config ->> 'detect_copy_paste')::boolean, true)
    when 'no_face' then v_exam.require_webcam and coalesce((v_exam.proctoring_config ->> 'detect_no_face')::boolean, true)
    when 'multiple_faces' then v_exam.require_webcam and coalesce((v_exam.proctoring_config ->> 'detect_multiple_faces')::boolean, true)
    when 'face_mismatch' then v_exam.require_webcam and coalesce((v_exam.proctoring_config ->> 'detect_face_match')::boolean, true)
    when 'mouse_anomaly' then coalesce((v_exam.proctoring_config ->> 'detect_mouse_behavior')::boolean, true)
    when 'network_io' then true
    else true
  end;

  select exists (
    select 1 from public.attempt_violations av
    where av.attempt_id = p_attempt_id
      and av.type = p_type
      and av.created_at > now() - interval '3 seconds'
  ) into v_recent_exists;

  if v_att.status <> 'in_progress' or not v_enabled or v_recent_exists then
    return jsonb_build_object(
      'violation_count', v_att.violation_count,
      'max_violations', v_exam.max_violations,
      'chances_left', greatest(0, v_exam.max_violations - v_att.violation_count),
      'weight', 0,
      'deduplicated', true,
      'risk_score', v_att.risk_score,
      'risk_level', v_att.risk_level,
      'auto_submitted', v_att.status = 'auto_submitted',
      'status', v_att.status,
      'snapshot_id', null,
      'retention_expires_at', v_ret_ts,
      'retention_days', v_retention_days
    );
  end if;

  v_weight := case p_type
    when 'tab_switch' then coalesce((v_exam.weights ->> 'tab_switch')::integer, 3)
    when 'window_blur' then coalesce((v_exam.weights ->> 'tab_switch')::integer, 3)
    when 'exit_fullscreen' then coalesce((v_exam.weights ->> 'exit_fullscreen')::integer, 3)
    when 'no_face' then coalesce((v_exam.weights ->> 'no_face')::integer, 2)
    when 'multiple_faces' then coalesce((v_exam.weights ->> 'multiple_faces')::integer, 4)
    when 'copy_paste' then coalesce((v_exam.weights ->> 'copy_paste')::integer, 1)
    when 'face_mismatch' then coalesce((v_exam.weights ->> 'face_mismatch')::integer, 4)
    when 'mouse_anomaly' then coalesce((v_exam.weights ->> 'mouse_anomaly')::integer, 2)
    when 'network_io' then coalesce((v_exam.weights ->> 'network_io')::integer, 3)
    else 1
  end;

  v_next_count := case
    when p_type = 'mouse_anomaly' then v_att.violation_count
    else v_att.violation_count + 1
  end;
  v_next_risk := v_att.risk_score + v_weight;
  v_low_max := coalesce((v_exam.risk_thresholds ->> 'low_max')::numeric, 5);
  v_med_max := coalesce((v_exam.risk_thresholds ->> 'medium_max')::numeric, 12);
  v_next_level := case
    when v_next_risk <= v_low_max then 'low'
    when v_next_risk <= v_med_max then 'medium'
    else 'high'
  end;
  v_auto_submitted := (p_type <> 'mouse_anomaly' and v_next_count >= v_exam.max_violations);

  insert into public.attempt_violations (id, attempt_id, user_id, type, detail, weight, retention_expires_at, created_at)
  values (v_viol_id, p_attempt_id, v_uid, p_type, left(coalesce(p_detail, ''), 500), v_weight, v_ret_ts, now());

  if p_snapshot_data is not null and length(trim(p_snapshot_data)) > 0 then
    insert into public.attempt_snapshots (id, attempt_id, user_id, image_data, face_count, status, violation_type, retention_expires_at, created_at)
    values (v_snap_id, p_attempt_id, v_uid, left(p_snapshot_data, 120000), greatest(0, least(10, coalesce(p_face_count, 1))), p_type, p_type, v_ret_ts, now());
  else
    v_snap_id := null;
  end if;

  perform set_config('fairtest.server_rpc', '1', true);

  update public.attempts
  set violation_count = v_next_count,
      risk_score = v_next_risk,
      risk_level = v_next_level,
      flagged_suspicious = (v_auto_submitted or v_next_level <> 'low'),
      updated_at = now()
  where id = p_attempt_id;

  if v_auto_submitted then
    perform public.grade_attempt_internal(p_attempt_id, 'auto_submitted', true);
  end if;

  return jsonb_build_object(
    'violation_count', v_next_count,
    'max_violations', v_exam.max_violations,
    'chances_left', greatest(0, v_exam.max_violations - v_next_count),
    'weight', v_weight,
    'deduplicated', false,
    'silent', (p_type = 'mouse_anomaly'),
    'risk_score', v_next_risk,
    'risk_level', v_next_level,
    'auto_submitted', v_auto_submitted,
    'status', case when v_auto_submitted then 'auto_submitted' else 'in_progress' end,
    'snapshot_id', v_snap_id,
    'retention_expires_at', v_ret_ts,
    'retention_days', v_retention_days
  );
end;
$$;

create or replace function public.submit_attempt(
  p_attempt_id text,
  p_status text default 'submitted'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  if not exists (
    select 1 from public.attempts where id = p_attempt_id and user_id = v_uid
  ) then
    raise exception 'ATTEMPT_NOT_FOUND';
  end if;

  return public.grade_attempt_internal(p_attempt_id, p_status, true);
end;
$$;

create or replace function public.heartbeat_attempt(p_attempt_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_att public.attempts%rowtype;
  v_exam public.exams%rowtype;
  v_deadline timestamptz;
  v_remaining integer;
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  select * into v_att from public.attempts where id = p_attempt_id and user_id = v_uid;
  if not found then
    raise exception 'ATTEMPT_NOT_FOUND';
  end if;

  select * into v_exam from public.exams where id = v_att.exam_id;
  v_deadline := least(
    v_att.start_time + make_interval(mins => v_exam.duration_minutes),
    v_exam.end_time
  );
  v_remaining := greatest(0, floor(extract(epoch from (v_deadline - now())))::integer);

  if v_remaining <= 0 and v_att.status = 'in_progress' then
    perform public.grade_attempt_internal(p_attempt_id, 'time_expired', true);
    return jsonb_build_object(
      'remaining_seconds', 0,
      'server_time', now(),
      'status', 'time_expired'
    );
  end if;

  return jsonb_build_object(
    'remaining_seconds', v_remaining,
    'server_time', now(),
    'status', v_att.status
  );
end;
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

create or replace function public.list_owned_recipient_emails()
returns table (email text, user_id uuid)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null or not public.is_instructor() then
    raise exception 'Instructor access required';
  end if;

  if public.is_admin() then
    return query
    select distinct lower(trim(u.email)) as email, u.user_id
    from public.user_private_info u
    where trim(coalesce(u.email, '')) <> '';
  else
    return query
    select distinct sub.email, sub.user_id from (
      select lower(trim(u.email)) as email, u.user_id
      from public.user_private_info u
      where u.user_id = v_uid
        and trim(coalesce(u.email, '')) <> ''
      union
      select lower(trim(u.email)) as email, u.user_id
      from public.class_enrollments ce
      join public.classes c on c.id = ce.class_id
      join public.user_private_info u on u.user_id = ce.student_uid
      where c.teacher_id = v_uid
        and trim(coalesce(u.email, '')) <> ''
      union
      select lower(trim(a.student_email)) as email, a.user_id
      from public.attempts a
      join public.exams ex on ex.id = a.exam_id
      where ex.created_by = v_uid
        and trim(coalesce(a.student_email, '')) <> ''
    ) sub;
  end if;
end;
$$;

-- Seed realistic student enrollments, varied attempts, violations, snapshots, and notifications (non-prod gated)
create or replace function public.seed_demo_student_activity()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_now timestamptz := now();
  v_ret timestamptz := now() + interval '30 days';
  v_student record;
  v_cls record;
  v_exam record;
  v_q record;
  v_idx integer := 0;
  v_enr_count integer := 0;
  v_att_count integer := 0;
  v_viol_count integer := 0;
  v_att_id text;
  v_q_ids jsonb;
  v_answers jsonb;
  v_text_answers jsonb;
  v_score numeric;
  v_total numeric;
  v_q_idx integer;
  v_opt_count integer;
  v_pick_correct boolean;
  v_status text;
  v_risk_score numeric;
  v_risk_level text;
  v_flagged boolean;
  v_review text;
  v_viol_num integer;
  v_svg_amber text := 'data:image/svg+xml;charset=utf-8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22320%22%20height%3D%22180%22%20viewBox%3D%220%200%20320%20180%22%3E%3Crect%20width%3D%22320%22%20height%3D%22180%22%20fill%3D%22%231c1917%22%2F%3E%3Crect%20x%3D%2210%22%20y%3D%2210%22%20width%3D%22300%22%20height%3D%22160%22%20rx%3D%228%22%20fill%3D%22none%22%20stroke%3D%22%23d97706%22%20stroke-width%3D%222%22%2F%3E%3Ctext%20x%3D%2226%22%20y%3D%2233%22%20font-family%3D%22monospace%22%20font-size%3D%2211%22%20fill%3D%22%23fff%22%3EFLAGGED%3A%20TAB%20SWITCH%3C%2Ftext%3E%3C%2Fsvg%3E';
  v_svg_red text := 'data:image/svg+xml;charset=utf-8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22320%22%20height%3D%22180%22%20viewBox%3D%220%200%20320%20180%22%3E%3Crect%20width%3D%22320%22%20height%3D%22180%22%20fill%3D%22%231f1215%22%2F%3E%3Crect%20x%3D%2210%22%20y%3D%2210%22%20width%3D%22300%22%20height%3D%22160%22%20rx%3D%228%22%20fill%3D%22none%22%20stroke%3D%22%23dc2626%22%20stroke-width%3D%222%22%2F%3E%3Ctext%20x%3D%2226%22%20y%3D%2233%22%20font-family%3D%22monospace%22%20font-size%3D%2211%22%20fill%3D%22%23fff%22%3EFLAGGED%3A%20FACE%20CHECK%3C%2Ftext%3E%3C%2Fsvg%3E';
begin
  if v_uid is null or not public.is_admin() then
    raise exception 'Administrator access required to seed demo activity';
  end if;
  if coalesce(current_setting('fairtest.enable_demo_seed', true), '') <> 'on' then
    raise exception 'Demo seeding is disabled in production (set fairtest.enable_demo_seed = ''on'' only in non-production)';
  end if;

  for v_student in
    select p.id, p.name, p.department, coalesce(u.email, '') as email
    from public.profiles p
    left join public.user_private_info u on u.user_id = p.id
    where p.role = 'student'
    order by p.created_at asc
    limit 5
  loop
    v_idx := v_idx + 1;

    for v_cls in
      select * from public.classes where id in ('CLS-OS301', 'CLS-DB204', 'CLS-ALG310')
    loop
      insert into public.class_enrollments (
        id, class_id, class_name, subject, section, teacher_name, join_code,
        student_uid, student_name, student_department, enrolled_by
      )
      values (
        v_cls.id || '_' || v_student.id::text,
        v_cls.id, v_cls.name, v_cls.subject, v_cls.section, v_cls.teacher_name, v_cls.join_code,
        v_student.id, v_student.name, v_student.department, v_uid
      )
      on conflict (class_id, student_uid) do nothing;

      if found then
        v_enr_count := v_enr_count + 1;
      end if;
    end loop;

    for v_exam in
      select * from public.exams
      where title in (
        'CS-310: Algorithms & Complexity Diagnostic (Study Guide Showcase)',
        'CS-204: SQL Indexing & Transactions Archive (Closed Window)',
        'CS-301: Operating Systems Midterm (Class-Based)',
        'CS-204: Database Systems Pool Exam (Access Code + Held Review)'
      )
    loop
      v_att_id := v_exam.id || '_' || v_student.id::text;
      if exists (select 1 from public.attempts where id = v_att_id) then
        continue;
      end if;

      v_q_ids := '[]'::jsonb;
      v_answers := '{}'::jsonb;
      v_text_answers := '{}'::jsonb;
      v_score := 0;
      v_total := 0;
      v_q_idx := 0;

      for v_q in
        select eq.*, ek.correct_option, ek.accepted_answers
        from public.exam_questions eq
        join public.exam_answer_keys ek on ek.question_id = eq.id
        where eq.exam_id = v_exam.id
        order by eq.created_at asc
      loop
        v_q_idx := v_q_idx + 1;
        if v_exam.pool_count > 0 and v_q_idx > v_exam.pool_count then
          exit;
        end if;
        v_q_ids := v_q_ids || to_jsonb(v_q.id);
        v_total := v_total + v_q.marks;
        if v_exam.title like 'CS-310:%' and v_q_idx = 4 then
          continue;
        end if;

        v_pick_correct :=
          case
            when v_exam.title like 'CS-310:%' then (v_q_idx >= 3)
            when v_exam.title like 'CS-204: SQL Indexing%' then (v_q_idx <> 2)
            when v_exam.title like 'CS-301: Operating Systems%' then ((v_q_idx + v_idx) % 2 = 0)
            else (v_q_idx % 2 = 1)
          end;

        if v_q.question_type = 'short_answer' then
          if v_pick_correct then
            v_text_answers := v_text_answers || jsonb_build_object(v_q.id, coalesce(v_q.accepted_answers ->> 0, 'answer'));
            v_score := v_score + v_q.marks;
          else
            v_text_answers := v_text_answers || jsonb_build_object(v_q.id, 'partial draft');
          end if;
        else
          v_opt_count := greatest(2, coalesce(jsonb_array_length(v_q.options), 2));
          if v_pick_correct then
            v_answers := v_answers || jsonb_build_object(v_q.id, v_q.correct_option);
            v_score := v_score + v_q.marks;
          else
            v_answers := v_answers || jsonb_build_object(v_q.id, (v_q.correct_option + 1) % v_opt_count);
          end if;
        end if;
      end loop;

      if jsonb_array_length(v_q_ids) = 0 then
        continue;
      end if;

      if v_exam.title like 'CS-301: Operating Systems%' then
        v_status := case when v_idx % 2 = 1 then 'auto_submitted' else 'submitted' end;
        v_viol_num := 3;
        v_risk_score := 11;
        v_risk_level := 'high';
        v_flagged := true;
        v_review := case when v_idx = 1 then 'pending' else 'confirmed_violation' end;
        if v_review = 'confirmed_violation' then v_score := 0; end if;
      elsif v_exam.title like 'CS-204: SQL Indexing%' then
        v_status := 'submitted';
        v_viol_num := 2;
        v_risk_score := 4;
        v_risk_level := 'medium';
        v_flagged := true;
        v_review := 'cleared';
      else
        v_status := 'submitted';
        v_viol_num := 0;
        v_risk_score := 0;
        v_risk_level := 'low';
        v_flagged := false;
        v_review := case when v_exam.results_published then 'cleared' else 'pending' end;
      end if;

      insert into public.attempts (
        id, exam_id, exam_title, enrolled_class_id, user_id, student_name, student_email,
        question_ids, option_orders, answers, text_answers, question_grades,
        start_time, submit_time, status, score, total_marks, violation_count,
        risk_score, risk_level, flagged_suspicious, review_decision, reviewer_note
      )
      values (
        v_att_id,
        v_exam.id,
        v_exam.title,
        coalesce(v_exam.assigned_class_ids ->> 0, ''),
        v_student.id,
        v_student.name,
        v_student.email,
        v_q_ids,
        '{}'::jsonb,
        v_answers,
        v_text_answers,
        '{}'::jsonb,
        v_now - interval '2 days',
        v_now - interval '2 days' + interval '15 minutes',
        v_status,
        v_score,
        v_total,
        v_viol_num,
        v_risk_score,
        v_risk_level,
        v_flagged,
        v_review,
        case when v_review = 'confirmed_violation' then 'Auto-submitted after repeated focus and face mismatch warnings.' else '' end
      );
      v_att_count := v_att_count + 1;

      if v_viol_num = 2 then
        insert into public.attempt_violations (id, attempt_id, user_id, type, detail, weight, retention_expires_at)
        values
          ('viol_' || v_att_id || '_1', v_att_id, v_student.id, 'tab_switch', 'Document hidden / switched away from exam tab (demo)', 3, v_ret),
          ('viol_' || v_att_id || '_2', v_att_id, v_student.id, 'copy_paste', 'Blocked clipboard copy shortcut (demo)', 1, v_ret)
        on conflict (id) do nothing;
        v_viol_count := v_viol_count + 2;

        insert into public.attempt_snapshots (id, attempt_id, user_id, image_data, face_count, status, violation_type, retention_expires_at)
        values ('snap_' || v_att_id || '_1', v_att_id, v_student.id, v_svg_amber, 1, 'tab_switch', 'tab_switch', v_ret)
        on conflict (id) do nothing;
      elsif v_viol_num = 3 then
        insert into public.attempt_violations (id, attempt_id, user_id, type, detail, weight, retention_expires_at)
        values
          ('viol_' || v_att_id || '_1', v_att_id, v_student.id, 'tab_switch', 'Switched away from monitored exam window (demo 1/3)', 3, v_ret),
          ('viol_' || v_att_id || '_2', v_att_id, v_student.id, 'exit_fullscreen', 'Exited mandatory fullscreen mode (demo 2/3)', 3, v_ret),
          ('viol_' || v_att_id || '_3', v_att_id, v_student.id, 'face_mismatch', 'Face descriptor distance exceeded match threshold (demo 3/3)', 5, v_ret)
        on conflict (id) do nothing;
        v_viol_count := v_viol_count + 3;

        insert into public.attempt_snapshots (id, attempt_id, user_id, image_data, face_count, status, violation_type, retention_expires_at)
        values
          ('snap_' || v_att_id || '_1', v_att_id, v_student.id, v_svg_amber, 0, 'no_face', 'no_face', v_ret),
          ('snap_' || v_att_id || '_2', v_att_id, v_student.id, v_svg_red, 1, 'face_mismatch', 'face_mismatch', v_ret)
        on conflict (id) do nothing;
      end if;
    end loop;

    insert into public.notifications (id, user_id, title, message, exam_id, is_read)
    values (
      'notif_demo_' || v_student.id::text,
      v_student.id,
      'Demo Study Guide & Results Ready',
      'Published results for CS-310 Diagnostic and CS-204 SQL Archive are ready to inspect in Exam History.',
      null,
      false
    )
    on conflict (id) do nothing;
  end loop;

  return jsonb_build_object(
    'enrolled_count', v_enr_count,
    'attempt_count', v_att_count,
    'violation_count', v_viol_count
  );
end;
$$;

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

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule('fairtest_purge_expired_evidence')
    where exists (select 1 from cron.job where jobname = 'fairtest_purge_expired_evidence');
    perform cron.schedule(
      'fairtest_purge_expired_evidence',
      '0 3 * * *',
      'select public.purge_expired_evidence(5000);'
    );
  end if;
exception when others then
  null;
end $$;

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
        'enforce_single_student_session', s.enforce_single_student_session,
        'portal_title', s.portal_title,
        'support_email', s.support_email,
        'announcement_banner', s.announcement_banner,
        'accent_theme', s.accent_theme,
        'max_exam_duration_minutes', s.max_exam_duration_minutes,
        'default_passing_percentage', s.default_passing_percentage,
        'idle_timeout_minutes', s.idle_timeout_minutes,
        'evidence_retention_days', s.evidence_retention_days,
        'enforce_exam_io_lockdown', s.enforce_exam_io_lockdown,
        'require_student_face_verification', s.require_student_face_verification,
        'allow_demo_seeding', s.allow_demo_seeding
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
      'enforce_single_student_session', true,
      'portal_title', 'FairTest',
      'support_email', '',
      'announcement_banner', '',
      'accent_theme', 'blue',
      'max_exam_duration_minutes', 180,
      'default_passing_percentage', 50,
      'idle_timeout_minutes', 30,
      'evidence_retention_days', 30,
      'enforce_exam_io_lockdown', true,
      'require_student_face_verification', true,
      'allow_demo_seeding', true
    )
  );
$$;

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

-- Explicit least-privilege EXECUTE grants (no PUBLIC or anon access to SECURITY DEFINER functions)
revoke all on function public.enforce_profile_role_protection() from public, anon, authenticated;
revoke all on function public.enforce_exam_class_ownership() from public, anon, authenticated;
revoke all on function public.enforce_attempt_update_protection() from public, anon, authenticated;
revoke all on function public.handle_new_auth_user() from public, anon, authenticated;
revoke all on function public.grade_attempt_internal(text, text, boolean) from public, anon, authenticated;

revoke all on function public.current_user_role() from public, anon;
revoke all on function public.is_admin() from public, anon;
revoke all on function public.is_instructor() from public, anon;
revoke all on function public.owns_class(text) from public, anon;
revoke all on function public.owns_exam(text) from public, anon;
revoke all on function public.owns_attempt(text) from public, anon;
revoke all on function public.teaches_student(uuid) from public, anon;

grant execute on function public.current_user_role() to authenticated;
grant execute on function public.is_admin() to authenticated;
grant execute on function public.is_instructor() to authenticated;
grant execute on function public.owns_class(text) to authenticated;
grant execute on function public.owns_exam(text) to authenticated;
grant execute on function public.owns_attempt(text) to authenticated;
grant execute on function public.teaches_student(uuid) to authenticated;

revoke all on function public.get_public_server_policy() from public;
grant execute on function public.get_public_server_policy() to anon, authenticated;

revoke all on function public.complete_user_onboarding(text, text, jsonb, text, text, text) from public, anon;
revoke all on function public.join_class_by_code(text) from public, anon;
revoke all on function public.join_class_exam_by_credentials(text, text) from public, anon;
revoke all on function public.start_attempt(text, text, boolean, boolean, text) from public, anon;
revoke all on function public.save_answers(text, jsonb, jsonb) from public, anon;
revoke all on function public.log_violation(text, text, text, text, integer) from public, anon;
revoke all on function public.submit_attempt(text, text) from public, anon;
revoke all on function public.heartbeat_attempt(text) from public, anon;
revoke all on function public.enroll_student_in_owned_class(text, text) from public, anon;
revoke all on function public.list_owned_recipient_emails() from public, anon;
revoke all on function public.admin_update_user_role(uuid, text) from public, anon;
revoke all on function public.admin_delete_user(uuid) from public, anon;
revoke all on function public.admin_list_user_auth_statuses() from public, anon;
revoke all on function public.admin_confirm_user_email(uuid) from public, anon;
revoke all on function public.admin_review_teacher_request(uuid, boolean) from public, anon;
revoke all on function public.admin_revoke_all_student_sessions() from public, anon;
revoke all on function public.admin_get_server_db_stats() from public, anon;
revoke all on function public.purge_expired_evidence(integer) from public, anon, authenticated;
revoke all on function public.seed_demo_student_activity() from public, anon;

grant execute on function public.complete_user_onboarding(text, text, jsonb, text, text, text) to authenticated;
grant execute on function public.join_class_by_code(text) to authenticated;
grant execute on function public.join_class_exam_by_credentials(text, text) to authenticated;
grant execute on function public.start_attempt(text, text, boolean, boolean, text) to authenticated;
grant execute on function public.save_answers(text, jsonb, jsonb) to authenticated;
grant execute on function public.log_violation(text, text, text, text, integer) to authenticated;
grant execute on function public.submit_attempt(text, text) to authenticated;
grant execute on function public.heartbeat_attempt(text) to authenticated;
grant execute on function public.enroll_student_in_owned_class(text, text) to authenticated;
grant execute on function public.list_owned_recipient_emails() to authenticated;
grant execute on function public.admin_update_user_role(uuid, text) to authenticated;
grant execute on function public.admin_delete_user(uuid) to authenticated;
grant execute on function public.admin_list_user_auth_statuses() to authenticated;
grant execute on function public.admin_confirm_user_email(uuid) to authenticated;
grant execute on function public.admin_review_teacher_request(uuid, boolean) to authenticated;
grant execute on function public.admin_revoke_all_student_sessions() to authenticated;
grant execute on function public.admin_get_server_db_stats() to authenticated;
grant execute on function public.seed_demo_student_activity() to authenticated;
