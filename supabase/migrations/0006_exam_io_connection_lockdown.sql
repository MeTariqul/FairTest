-- =============================================================================
-- Migration 0006: Active Exam I/O Monitor & Connection Lockdown Telemetry
-- Purpose: Extend public.log_violation(...) to accept 'network_io' for
--          blocked outbound connections and unauthorized device/DOM I/O attempts
--          during active exams (default risk weight 3).
-- Safe to run multiple times (idempotent CREATE OR REPLACE FUNCTION).
-- =============================================================================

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

  if p_type not in (
    'tab_switch',
    'window_blur',
    'exit_fullscreen',
    'copy_paste',
    'no_face',
    'multiple_faces',
    'face_mismatch',
    'mouse_anomaly',
    'network_io'
  ) then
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
