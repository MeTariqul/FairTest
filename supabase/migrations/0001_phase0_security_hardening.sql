-- FairTest Migration 0001: Phase 0 Security, Ownership RLS & Server-Authoritative Exam RPCs
-- Covers findings F1, F2, F3, F4, F5, F6, F7, F8, F10.
-- Run AFTER comparing your live database via 0000_compare_live_schema.sql.

-- ---------------------------------------------------------------------------
-- 1. Teacher Approval Columns (F1) & Timestamptz Conversions (F5)
-- ---------------------------------------------------------------------------

alter table public.profiles
  add column if not exists requested_role text not null default 'student';
alter table public.profiles
  drop constraint if exists profiles_requested_role_check;
alter table public.profiles
  add constraint profiles_requested_role_check check (requested_role in ('student', 'teacher'));

alter table public.profiles
  add column if not exists teacher_approval_status text not null default 'none';
alter table public.profiles
  drop constraint if exists profiles_teacher_approval_status_check;
alter table public.profiles
  add constraint profiles_teacher_approval_status_check
  check (teacher_approval_status in ('none', 'pending', 'approved', 'rejected'));

-- Backfill approval status for existing admins/teachers
update public.profiles
set teacher_approval_status = 'approved'
where role in ('admin', 'teacher') and teacher_approval_status = 'none';

-- Idempotent conversion of TEXT timestamp columns to real timestamptz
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

-- ---------------------------------------------------------------------------
-- 2. Ownership Helper Functions (F2)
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

-- ---------------------------------------------------------------------------
-- 3. Role Protection & Teacher Approval Gate (F1)
-- ---------------------------------------------------------------------------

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

  if not public.is_admin() then
    if new.role is distinct from old.role
       or new.requested_role is distinct from old.requested_role
       or new.teacher_approval_status is distinct from old.teacher_approval_status then
      raise exception 'Only administrators may modify account roles or teacher approval status';
    end if;
  end if;
  return new;
end;
$$;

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
    -- F1 fix: never self-grant 'teacher' at signup; require admin approval.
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
    false,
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
  v_existing public.profiles%rowtype;
  v_requested_role text := case when lower(trim(coalesce(p_role, ''))) = 'teacher' then 'teacher' else 'student' end;
  v_assigned_role text;
  v_approval_status text;
  v_has_descriptor boolean := (jsonb_typeof(p_face_descriptor) = 'array' and jsonb_array_length(p_face_descriptor) = 128);
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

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

-- ---------------------------------------------------------------------------
-- 4. Attempt Immutability Trigger & Server-Authoritative Exam RPCs (F3, F4, F5)
-- ---------------------------------------------------------------------------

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

  -- Direct UPDATEs on attempts are reserved exclusively for the exam owner / admin.
  if not public.owns_exam(old.exam_id) then
    raise exception 'Students must update exam attempts via authorized RPCs';
  end if;

  -- Even instructors cannot rewrite a student's historical answers, question order, or start time
  -- after submission unless performing a formal retake reset.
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

  -- Check existing attempt first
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

  if now() < v_exam.start_time then
    raise exception 'EXAM_NOT_OPEN';
  end if;
  if now() > v_exam.end_time then
    raise exception 'EXAM_CLOSED';
  end if;
  if v_exam.require_webcam and not coalesce(p_consented_camera, false) then
    raise exception 'CAMERA_REQUIRED';
  end if;

  if coalesce(v_exam.has_access_code, false) then
    v_entered_hash := encode(sha256(convert_to(trim(coalesce(p_access_code, '')), 'UTF8')), 'hex');
    if trim(coalesce(p_access_code, '')) = '' or v_entered_hash <> coalesce(v_exam.access_code_hash, '') then
      raise exception 'INVALID_ACCESS_CODE';
    end if;
  end if;

  -- Check class enrollment
  select ce.class_id into v_enrolled_class_id
  from public.class_enrollments ce
  where ce.student_uid = v_uid
    and (v_exam.assigned_class_ids ? ce.class_id)
  limit 1;

  if v_enrolled_class_id is null or v_enrolled_class_id = '' then
    raise exception 'NOT_ENROLLED_IN_CLASS';
  end if;

  -- Draw & shuffle questions and options server-side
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
  v_ret_ts timestamptz := now() + interval '30 days';
  v_viol_id text := 'viol_' || replace(gen_random_uuid()::text, '-', '');
  v_snap_id text := 'snap_' || replace(gen_random_uuid()::text, '-', '');
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  if p_type not in ('tab_switch', 'window_blur', 'exit_fullscreen', 'copy_paste', 'no_face', 'multiple_faces', 'face_mismatch') then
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
      'retention_days', 30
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
    else 1
  end;

  v_next_count := v_att.violation_count + 1;
  v_next_risk := v_att.risk_score + v_weight;
  v_low_max := coalesce((v_exam.risk_thresholds ->> 'low_max')::numeric, 5);
  v_med_max := coalesce((v_exam.risk_thresholds ->> 'medium_max')::numeric, 12);
  v_next_level := case
    when v_next_risk <= v_low_max then 'low'
    when v_next_risk <= v_med_max then 'medium'
    else 'high'
  end;
  v_auto_submitted := (v_next_count >= v_exam.max_violations);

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
    'risk_score', v_next_risk,
    'risk_level', v_next_level,
    'auto_submitted', v_auto_submitted,
    'status', case when v_auto_submitted then 'auto_submitted' else 'in_progress' end,
    'snapshot_id', v_snap_id,
    'retention_expires_at', v_ret_ts,
    'retention_days', 30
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

-- Owned-class student enrollment helper (avoids needing global student directory read)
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

  return jsonb_build_object('ok', true, 'added', found, 'student_uid', v_stu.id);
end;
$$;

-- Owned-recipient email list for instructor mail authorization (F9)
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

-- ---------------------------------------------------------------------------
-- 5. Fix Demo Seeding (F7) & Gate Destructive/Demo RPCs (F6) & DB Retention (F10)
-- ---------------------------------------------------------------------------

create or replace function public.admin_reset_full_database()
returns jsonb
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
  if not public.is_admin() then
    raise exception 'Administrator access required';
  end if;
  if coalesce(current_setting('fairtest.enable_destructive_reset', true), '') <> 'on' then
    raise exception 'Full database reset is disabled in production (set fairtest.enable_destructive_reset = ''on'' only in non-production)';
  end if;

  delete from public.attempt_snapshots;
  delete from public.attempt_violations;
  delete from public.attempts;
  delete from public.exam_answer_keys;
  delete from public.exam_questions;
  delete from public.exam_secrets;
  delete from public.exams;
  delete from public.question_bank;
  delete from public.class_enrollments;
  delete from public.classes;
  delete from public.notifications;
  delete from public.audit_logs;
  delete from public.user_private_info;
  delete from public.profiles;
  delete from auth.users;

  return jsonb_build_object('ok', true);
end;
$$;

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

      -- F7 fix: insert ONLY actual schema columns (no exam_id, image_data instead of image_url)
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

-- F10: DB-enforced evidence retention purge (+ pg_cron registration when available)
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
  -- Allow pg_cron (auth.uid() is null in background worker) or admin caller
  if auth.uid() is not null and not public.is_admin() then
    raise exception 'Administrator access required';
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
  -- pg_cron not enabled on this Postgres instance; schedule via Supabase Dashboard / Edge Function
  null;
end $$;

-- ---------------------------------------------------------------------------
-- 6. Replace Global is_instructor() RLS Policies with Ownership-Scoped RLS (F2-F4)
-- ---------------------------------------------------------------------------

-- profiles: students see self; teachers see self + students they teach; admins see all
drop policy if exists "profiles_select" on public.profiles;
create policy "profiles_select" on public.profiles
  for select to authenticated
  using (
    auth.uid() = id
    or public.is_admin()
    or (public.is_instructor() and role = 'student' and public.teaches_student(id))
  );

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

-- exam_questions: exam owner/admin, OR student ONLY for questions drawn into their started attempt (active window or published review)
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

-- exam_answer_keys: ONLY exam owner/admin, OR student after results_published & attempt submitted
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

-- attempts: students can SELECT own attempts ONLY; instructors can SELECT/UPDATE ONLY attempts on exams they own.
-- Direct student INSERT/UPDATE is REMOVED (must go through start_attempt / save_answers / log_violation / submit_attempt RPCs).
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

-- attempt_violations: direct INSERT removed (must use log_violation RPC); SELECT scoped to owner or exam owner
drop policy if exists "violations_select" on public.attempt_violations;
create policy "violations_select" on public.attempt_violations
  for select to authenticated
  using (user_id = auth.uid() or public.owns_attempt(attempt_id));

drop policy if exists "violations_insert" on public.attempt_violations;

-- attempt_snapshots: direct INSERT removed (must use log_violation RPC); SELECT scoped to owner or exam owner
drop policy if exists "snapshots_select" on public.attempt_snapshots;
create policy "snapshots_select" on public.attempt_snapshots
  for select to authenticated
  using (user_id = auth.uid() or public.owns_attempt(attempt_id));

drop policy if exists "snapshots_insert" on public.attempt_snapshots;

-- notifications: teachers can notify ONLY students on their own exams or in their own classes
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

-- ---------------------------------------------------------------------------
-- 7. Explicit REVOKE FROM PUBLIC / anon + Least-Privilege GRANTs (F6, F8)
-- ---------------------------------------------------------------------------

-- Trigger functions: never directly executable by API callers
revoke all on function public.enforce_profile_role_protection() from public, anon, authenticated;
revoke all on function public.enforce_attempt_update_protection() from public, anon, authenticated;
revoke all on function public.handle_new_auth_user() from public, anon, authenticated;

-- Internal grading helper: never directly executable by API callers
revoke all on function public.grade_attempt_internal(text, text, boolean) from public, anon, authenticated;

-- Ownership / role helpers used in RLS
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

-- User & Exam RPCs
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
revoke all on function public.admin_delete_user(uuid) from public, anon;
revoke all on function public.admin_list_user_auth_statuses() from public, anon;
revoke all on function public.admin_confirm_user_email(uuid) from public, anon;
revoke all on function public.admin_review_teacher_request(uuid, boolean) from public, anon;
revoke all on function public.purge_expired_evidence(integer) from public, anon;
revoke all on function public.admin_reset_full_database() from public, anon;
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
grant execute on function public.admin_delete_user(uuid) to authenticated;
grant execute on function public.admin_list_user_auth_statuses() to authenticated;
grant execute on function public.admin_confirm_user_email(uuid) to authenticated;
grant execute on function public.admin_review_teacher_request(uuid, boolean) to authenticated;
grant execute on function public.purge_expired_evidence(integer) to authenticated;
grant execute on function public.admin_reset_full_database() to authenticated;
grant execute on function public.seed_demo_student_activity() to authenticated;

-- Revoke legacy start_exam_retake from public/anon (or keep backward-compat gated)
do $$
begin
  if exists (select 1 from pg_proc where proname = 'start_exam_retake') then
    revoke all on function public.start_exam_retake(text, jsonb, jsonb, numeric, boolean, text) from public, anon, authenticated;
  end if;
end $$;

-- =============================================================================
-- ROLLBACK NOTE:
-- If you need to roll back 0001:
-- 1. Restore prior RLS policies ("attempts_insert", "attempts_update", "violations_insert",
--    "snapshots_insert", and prior is_instructor()-scoped policies) from git history of supabase/schema.sql.
-- 2. Note that converting text timestamps -> timestamptz is lossless; to revert types:
--    alter table public.exams alter column start_time type text using to_char(start_time at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
--    (and similarly for attempts / violations / snapshots).
-- =============================================================================
