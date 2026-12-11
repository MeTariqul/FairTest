-- FairTest Migration 0008: Optional Face Registration at Signup & Mandatory Gate on Camera-Enabled Exams
-- 1. Updates complete_user_onboarding() so users who sign up without a face scan keep face_registered = false
--    (while preserving optional captures and admins).
-- 2. Updates start_attempt() so camera-enabled exams (require_webcam = true) require FACE_REGISTRATION_REQUIRED
--    whenever the user's profile does not have face_registered = true.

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
