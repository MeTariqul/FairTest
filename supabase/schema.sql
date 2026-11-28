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
  department text not null default '',
  bio text not null default '',
  preferences jsonb not null default '{}'::jsonb,
  face_registered boolean not null default false,
  face_descriptor_ready boolean not null default false,
  active_session_id text not null default '',
  active_session_at text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.user_private_info (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  email text not null default '',
  student_id text not null default '',
  face_image_data text not null default '',
  face_descriptor jsonb not null default '[]'::jsonb,
  face_registered_at text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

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
  start_time text not null,
  end_time text not null,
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

-- Idempotent migration for existing deployments: convert any legacy 'all' exams to 'classes' and enforce class/meeting-join only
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

create table if not exists public.exam_answer_keys (
  question_id text primary key references public.exam_questions(id) on delete cascade,
  exam_id text not null references public.exams(id) on delete cascade,
  question_type text not null default 'mcq' check (question_type in ('mcq', 'true_false', 'short_answer')),
  correct_option integer not null default 0,
  accepted_answers jsonb not null default '[]'::jsonb,
  marks integer not null default 1 check (marks between 1 and 100),
  updated_at timestamptz not null default now()
);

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
  start_time text not null,
  submit_time text not null default '',
  status text not null default 'in_progress' check (status in ('in_progress', 'submitted', 'auto_submitted', 'time_expired')),
  score numeric not null default 0,
  total_marks numeric not null default 0,
  violation_count integer not null default 0,
  risk_score numeric not null default 0,
  risk_level text not null default 'low' check (risk_level in ('low', 'medium', 'high')),
  flagged_suspicious boolean not null default false,
  review_decision text not null default 'pending' check (review_decision in ('pending', 'cleared', 'confirmed_violation')),
  reviewer_note text not null default '',
  reviewed_at text not null default '',
  retake_allowed boolean not null default false,
  retake_count integer not null default 0,
  retake_granted_by uuid,
  retake_granted_at text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (exam_id, user_id)
);

-- Idempotent migration for existing deployments: per-student exam retake support
alter table public.attempts add column if not exists retake_allowed boolean not null default false;
alter table public.attempts add column if not exists retake_count integer not null default 0;
alter table public.attempts add column if not exists retake_granted_by uuid;
alter table public.attempts add column if not exists retake_granted_at text not null default '';

create table if not exists public.attempt_violations (
  id text primary key,
  attempt_id text not null references public.attempts(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  type text not null,
  detail text not null default '',
  weight integer not null default 1,
  retention_expires_at text not null default '',
  created_at timestamptz not null default now()
);

create table if not exists public.attempt_snapshots (
  id text primary key,
  attempt_id text not null references public.attempts(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  image_data text not null default '',
  face_count integer not null default 0,
  status text not null default 'ok',
  violation_type text not null default '',
  retention_expires_at text not null default '',
  created_at timestamptz not null default now()
);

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

-- Prevent non-admin users from altering roles directly
create or replace function public.enforce_profile_role_protection()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if current_setting('fairtest.allow_role_bootstrap', true) = '1' then
    return new;
  end if;

  if new.role is distinct from old.role and not public.is_admin() then
    raise exception 'Only administrators may modify account roles';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_profiles_role_protection on public.profiles;
create trigger trg_profiles_role_protection
  before update on public.profiles
  for each row
  execute function public.enforce_profile_role_protection();

-- Prevent students from modifying finalized score, review, or retake fields on attempts
create or replace function public.enforce_attempt_update_protection()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if current_setting('fairtest.allow_retake_reset', true) = '1' then
    return new;
  end if;

  if not public.is_instructor() then
    if new.score is distinct from old.score
       or new.review_decision is distinct from old.review_decision
       or new.reviewer_note is distinct from old.reviewer_note
       or new.reviewed_at is distinct from old.reviewed_at
       or new.question_grades is distinct from old.question_grades
       or new.retake_allowed is distinct from old.retake_allowed
       or new.retake_count is distinct from old.retake_count
       or new.retake_granted_by is distinct from old.retake_granted_by
       or new.retake_granted_at is distinct from old.retake_granted_at then
      raise exception 'Only instructors may alter grades, integrity rulings, or retake permissions';
    end if;
    if old.status <> 'in_progress' and new.status = 'in_progress' then
      raise exception 'Submitted exam attempts cannot be reopened by students';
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

-- Securely consume an instructor-approved retake and reset the attempt for a fresh session
drop function if exists public.start_exam_retake(text, jsonb, jsonb, numeric, boolean, text);
create or replace function public.start_exam_retake(
  p_exam_id text,
  p_question_ids jsonb,
  p_option_orders jsonb default '{}'::jsonb,
  p_total_marks numeric default 0,
  p_student_face_registered boolean default false,
  p_student_face_data text default ''
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_attempt public.attempts%rowtype;
  v_exam public.exams%rowtype;
  v_now text := to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  if jsonb_typeof(p_question_ids) <> 'array' or jsonb_array_length(p_question_ids) = 0 then
    raise exception 'Exam questions are required to start a retake';
  end if;

  select * into v_exam from public.exams where id = p_exam_id;
  if not found then
    raise exception 'Exam not found';
  end if;

  if v_exam.start_time::timestamptz > now() then
    raise exception 'This exam has not opened yet';
  end if;

  select * into v_attempt
  from public.attempts
  where exam_id = p_exam_id and user_id = v_uid
  for update;

  if not found then
    raise exception 'No previous attempt found for retake';
  end if;

  if v_attempt.status = 'in_progress' then
    return v_attempt.id;
  end if;

  if coalesce(v_attempt.retake_allowed, false) = false then
    raise exception 'Retake is not enabled for this student on this exam';
  end if;

  perform set_config('fairtest.allow_retake_reset', '1', true);

  delete from public.attempt_violations where attempt_id = v_attempt.id;
  delete from public.attempt_snapshots where attempt_id = v_attempt.id;

  update public.attempts
  set
    question_ids = p_question_ids,
    option_orders = coalesce(p_option_orders, '{}'::jsonb),
    answers = '{}'::jsonb,
    text_answers = '{}'::jsonb,
    question_grades = '{}'::jsonb,
    start_time = v_now,
    submit_time = '',
    status = 'in_progress',
    score = 0,
    total_marks = greatest(0, coalesce(p_total_marks, 0)),
    violation_count = 0,
    risk_score = 0,
    risk_level = 'low',
    flagged_suspicious = false,
    review_decision = 'pending',
    reviewer_note = '',
    reviewed_at = '',
    retake_allowed = false,
    retake_count = coalesce(v_attempt.retake_count, 0) + 1,
    retake_granted_by = null,
    retake_granted_at = '',
    student_face_registered = coalesce(p_student_face_registered, v_attempt.student_face_registered),
    student_face_data = left(coalesce(p_student_face_data, ''), 120000),
    updated_at = now()
  where id = v_attempt.id;

  return v_attempt.id;
end;
$$;

-- Atomic onboarding RPC: first registered user on a fresh project becomes Admin; subsequent users register as Student or Teacher
drop function if exists public.complete_user_onboarding(text, text, jsonb, text, text);
create or replace function public.complete_user_onboarding(
  p_name text,
  p_face_image_data text,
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
  v_email text := coalesce(auth.jwt() ->> 'email', '');
  v_existing_role text;
  v_requested_role text := case when lower(trim(coalesce(p_role, ''))) = 'teacher' then 'teacher' else 'student' end;
  v_assigned_role text;
  v_now text := to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_has_descriptor boolean := (jsonb_typeof(p_face_descriptor) = 'array' and jsonb_array_length(p_face_descriptor) = 128);
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  if char_length(trim(coalesce(p_name, ''))) < 2 then
    raise exception 'Full name must be at least 2 characters';
  end if;

  perform pg_advisory_xact_lock(90210);

  select role into v_existing_role from public.profiles where id = v_uid;
  if v_existing_role is not null then
    v_assigned_role := v_existing_role;
  else
    if not exists (select 1 from public.profiles) then
      v_assigned_role := 'admin';
    else
      v_assigned_role := v_requested_role;
    end if;
  end if;

  perform set_config('fairtest.allow_role_bootstrap', '1', true);

  insert into public.profiles (
    id, name, role, department, bio, preferences,
    face_registered, face_descriptor_ready,
    active_session_id, active_session_at, created_at, updated_at
  )
  values (
    v_uid,
    left(trim(p_name), 100),
    v_assigned_role,
    '',
    '',
    '{"email_notifications":true,"compact_tables":false,"high_contrast_timer":false,"timezone":"UTC","default_exam_duration":20,"default_max_violations":3}'::jsonb,
    true,
    v_has_descriptor,
    coalesce(p_session_id, ''),
    v_now,
    now(),
    now()
  )
  on conflict (id) do update set
    name = excluded.name,
    face_registered = true,
    face_descriptor_ready = excluded.face_descriptor_ready,
    active_session_id = case when coalesce(p_session_id, '') <> '' then excluded.active_session_id else public.profiles.active_session_id end,
    active_session_at = case when coalesce(p_session_id, '') <> '' then excluded.active_session_at else public.profiles.active_session_at end,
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
    v_now,
    now(),
    now()
  )
  on conflict (user_id) do update set
    email = case when v_email <> '' then v_email else public.user_private_info.email end,
    face_image_data = excluded.face_image_data,
    face_descriptor = excluded.face_descriptor,
    face_registered_at = v_now,
    updated_at = now();

  return v_assigned_role;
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

-- profiles
drop policy if exists "profiles_select" on public.profiles;
create policy "profiles_select" on public.profiles
  for select to authenticated
  using (auth.uid() = id or public.is_instructor());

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

-- classes
drop policy if exists "classes_select" on public.classes;
create policy "classes_select" on public.classes
  for select to authenticated
  using (
    public.is_instructor()
    or exists (
      select 1 from public.class_enrollments ce
      where ce.class_id = id and ce.student_uid = auth.uid()
    )
  );

drop policy if exists "classes_insert" on public.classes;
create policy "classes_insert" on public.classes
  for insert to authenticated
  with check (public.is_instructor());

drop policy if exists "classes_update" on public.classes;
create policy "classes_update" on public.classes
  for update to authenticated
  using (public.is_instructor())
  with check (public.is_instructor());

drop policy if exists "classes_delete" on public.classes;
create policy "classes_delete" on public.classes
  for delete to authenticated
  using (public.is_instructor());

-- class_enrollments
drop policy if exists "enrollments_select" on public.class_enrollments;
create policy "enrollments_select" on public.class_enrollments
  for select to authenticated
  using (student_uid = auth.uid() or public.is_instructor());

drop policy if exists "enrollments_insert" on public.class_enrollments;
create policy "enrollments_insert" on public.class_enrollments
  for insert to authenticated
  with check (public.is_instructor());

drop policy if exists "enrollments_delete" on public.class_enrollments;
create policy "enrollments_delete" on public.class_enrollments
  for delete to authenticated
  using (student_uid = auth.uid() or public.is_instructor());

-- question_bank
drop policy if exists "question_bank_instructors" on public.question_bank;
create policy "question_bank_instructors" on public.question_bank
  for all to authenticated
  using (public.is_instructor())
  with check (public.is_instructor());

-- exams
drop policy if exists "exams_select" on public.exams;
create policy "exams_select" on public.exams
  for select to authenticated
  using (
    public.is_instructor()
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
  using (public.is_instructor())
  with check (public.is_instructor());

-- exam_secrets
drop policy if exists "exam_secrets_instructors" on public.exam_secrets;
create policy "exam_secrets_instructors" on public.exam_secrets
  for all to authenticated
  using (public.is_instructor())
  with check (public.is_instructor());

-- exam_questions
drop policy if exists "exam_questions_select" on public.exam_questions;
create policy "exam_questions_select" on public.exam_questions
  for select to authenticated
  using (
    public.is_instructor()
    or exists (
      select 1 from public.exams e
      where e.id = exam_id
        and (
          exists (
            select 1 from public.class_enrollments ce
            where ce.student_uid = auth.uid()
              and (e.assigned_class_ids ? ce.class_id)
          )
          or exists (
            select 1 from public.attempts a
            where a.exam_id = e.id and a.user_id = auth.uid()
          )
        )
    )
  );

drop policy if exists "exam_questions_write" on public.exam_questions;
create policy "exam_questions_write" on public.exam_questions
  for all to authenticated
  using (public.is_instructor())
  with check (public.is_instructor());

-- exam_answer_keys (hidden from students until submitted & published)
drop policy if exists "exam_keys_select" on public.exam_answer_keys;
create policy "exam_keys_select" on public.exam_answer_keys
  for select to authenticated
  using (
    public.is_instructor()
    or exists (
      select 1
      from public.exams e
      join public.attempts a on a.exam_id = e.id
      where e.id = exam_id
        and a.user_id = auth.uid()
        and e.results_published = true
        and a.status <> 'in_progress'
    )
  );

drop policy if exists "exam_keys_write" on public.exam_answer_keys;
create policy "exam_keys_write" on public.exam_answer_keys
  for all to authenticated
  using (public.is_instructor())
  with check (public.is_instructor());

-- attempts
drop policy if exists "attempts_select" on public.attempts;
create policy "attempts_select" on public.attempts
  for select to authenticated
  using (user_id = auth.uid() or public.is_instructor());

drop policy if exists "attempts_insert" on public.attempts;
create policy "attempts_insert" on public.attempts
  for insert to authenticated
  with check (
    user_id = auth.uid()
    and status = 'in_progress'
    and exists (
      select 1 from public.exams e
      where e.id = exam_id
        and exists (
          select 1 from public.class_enrollments ce
          where ce.student_uid = auth.uid()
            and (e.assigned_class_ids ? ce.class_id)
        )
    )
  );

drop policy if exists "attempts_update" on public.attempts;
create policy "attempts_update" on public.attempts
  for update to authenticated
  using (user_id = auth.uid() or public.is_instructor())
  with check (user_id = auth.uid() or public.is_instructor());

-- attempt_violations
drop policy if exists "violations_select" on public.attempt_violations;
create policy "violations_select" on public.attempt_violations
  for select to authenticated
  using (user_id = auth.uid() or public.is_instructor());

drop policy if exists "violations_insert" on public.attempt_violations;
create policy "violations_insert" on public.attempt_violations
  for insert to authenticated
  with check (user_id = auth.uid());

drop policy if exists "violations_delete" on public.attempt_violations;
create policy "violations_delete" on public.attempt_violations
  for delete to authenticated
  using (public.is_admin());

-- attempt_snapshots
drop policy if exists "snapshots_select" on public.attempt_snapshots;
create policy "snapshots_select" on public.attempt_snapshots
  for select to authenticated
  using (user_id = auth.uid() or public.is_instructor());

drop policy if exists "snapshots_insert" on public.attempt_snapshots;
create policy "snapshots_insert" on public.attempt_snapshots
  for insert to authenticated
  with check (user_id = auth.uid());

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
  with check (public.is_instructor());

-- audit_logs (append-only)
drop policy if exists "audit_logs_select" on public.audit_logs;
create policy "audit_logs_select" on public.audit_logs
  for select to authenticated
  using (public.is_admin());

drop policy if exists "audit_logs_insert" on public.audit_logs;
create policy "audit_logs_insert" on public.audit_logs
  for insert to authenticated
  with check (auth.uid() is not null and actor_id = auth.uid());

-- Seed realistic student enrollments, varied attempts, violations, snapshots, and notifications for existing student accounts
create or replace function public.seed_demo_student_activity()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_now timestamptz := now();
  v_ret text := to_char((now() + interval '30 days') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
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
  v_svg_amber text := 'data:image/svg+xml;charset=utf-8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22320%22%20height%3D%22180%22%20viewBox%3D%220%200%20320%20180%22%3E%3Crect%20width%3D%22320%22%20height%3D%22180%22%20fill%3D%22%231c1917%22%2F%3E%3Crect%20x%3D%2210%22%20y%3D%2210%22%20width%3D%22300%22%20height%3D%22160%22%20rx%3D%228%22%20fill%3D%22none%22%20stroke%3D%22%23d97706%22%20stroke-width%3D%222%22%2F%3E%3Crect%20x%3D%2218%22%20y%3D%2218%22%20width%3D%22130%22%20height%3D%2222%22%20rx%3D%224%22%20fill%3D%22%23d97706%22%2F%3E%3Ctext%20x%3D%2226%22%20y%3D%2233%22%20font-family%3D%22monospace%22%20font-size%3D%2211%22%20fill%3D%22%23fff%22%3EFLAGGED%3A%20TAB%20SWITCH%3C%2Ftext%3E%3C%2Fsvg%3E';
  v_svg_red text := 'data:image/svg+xml;charset=utf-8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22320%22%20height%3D%22180%22%20viewBox%3D%220%200%20320%20180%22%3E%3Crect%20width%3D%22320%22%20height%3D%22180%22%20fill%3D%22%231f1215%22%2F%3E%3Crect%20x%3D%2210%22%20y%3D%2210%22%20width%3D%22300%22%20height%3D%22160%22%20rx%3D%228%22%20fill%3D%22none%22%20stroke%3D%22%23dc2626%22%20stroke-width%3D%222%22%2F%3E%3Crect%20x%3D%2218%22%20y%3D%2218%22%20width%3D%22136%22%20height%3D%2222%22%20rx%3D%224%22%20fill%3D%22%23dc2626%22%2F%3E%3Ctext%20x%3D%2226%22%20y%3D%2233%22%20font-family%3D%22monospace%22%20font-size%3D%2211%22%20fill%3D%22%23fff%22%3EFLAGGED%3A%20FACE%20CHECK%3C%2Ftext%3E%3C%2Fsvg%3E';
begin
  if v_uid is null or not public.is_instructor() then
    raise exception 'Instructor access required';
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

    -- Enroll in standard class-based demo cohorts (keep CLS-SEC410 un-enrolled for Class ID + Join Code testing)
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

    -- Seed varied attempts across the main demo exams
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
          continue; -- leave 1 unanswered for study guide stats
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
        if v_review = 'confirmed_violation' then
          v_score := 0;
        end if;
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
        to_char((v_now - interval '2 days') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        to_char((v_now - interval '2 days' + interval '15 minutes') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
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
        insert into public.attempt_violations (id, attempt_id, exam_id, user_id, type, detail, weight, retention_expires_at)
        values
          ('viol_' || v_att_id || '_1', v_att_id, v_exam.id, v_student.id, 'tab_switch', 'Document hidden / switched away from exam tab (demo)', 3, v_ret),
          ('viol_' || v_att_id || '_2', v_att_id, v_exam.id, v_student.id, 'copy_paste', 'Blocked clipboard copy shortcut (demo)', 1, v_ret)
        on conflict (id) do nothing;
        v_viol_count := v_viol_count + 2;

        insert into public.attempt_snapshots (id, attempt_id, exam_id, user_id, image_url, face_count, status, violation_type, retention_expires_at)
        values ('snap_' || v_att_id || '_1', v_att_id, v_exam.id, v_student.id, v_svg_amber, 1, 'tab_switch', 'tab_switch', v_ret)
        on conflict (id) do nothing;
      elsif v_viol_num = 3 then
        insert into public.attempt_violations (id, attempt_id, exam_id, user_id, type, detail, weight, retention_expires_at)
        values
          ('viol_' || v_att_id || '_1', v_att_id, v_exam.id, v_student.id, 'tab_switch', 'Switched away from monitored exam window (demo 1/3)', 3, v_ret),
          ('viol_' || v_att_id || '_2', v_att_id, v_exam.id, v_student.id, 'exit_fullscreen', 'Exited mandatory fullscreen mode (demo 2/3)', 3, v_ret),
          ('viol_' || v_att_id || '_3', v_att_id, v_exam.id, v_student.id, 'face_mismatch', 'Face descriptor distance exceeded match threshold (demo 3/3)', 5, v_ret)
        on conflict (id) do nothing;
        v_viol_count := v_viol_count + 3;

        insert into public.attempt_snapshots (id, attempt_id, exam_id, user_id, image_url, face_count, status, violation_type, retention_expires_at)
        values
          ('snap_' || v_att_id || '_1', v_att_id, v_exam.id, v_student.id, v_svg_amber, 0, 'no_face', 'no_face', v_ret),
          ('snap_' || v_att_id || '_2', v_att_id, v_exam.id, v_student.id, v_svg_red, 1, 'face_mismatch', 'face_mismatch', v_ret)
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

-- Grants for authenticated callers on RPC functions
grant execute on function public.complete_user_onboarding(text, text, jsonb, text, text, text) to authenticated;
grant execute on function public.join_class_by_code(text) to authenticated;
grant execute on function public.join_class_exam_by_credentials(text, text) to authenticated;
grant execute on function public.seed_demo_student_activity() to authenticated;
grant execute on function public.start_exam_retake(text, jsonb, jsonb, numeric, boolean, text) to authenticated;
