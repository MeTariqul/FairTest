-- FairTest Migration 0007: Role-based & Institution Customization Options
-- Adds branding, notice banner, accent theme, session/exam policy caps, and security defaults
-- to public.system_settings, and exposes safe public policy fields via get_public_server_policy().

alter table public.system_settings
  add column if not exists portal_title text not null default 'FairTest',
  add column if not exists support_email text not null default '',
  add column if not exists announcement_banner text not null default '',
  add column if not exists accent_theme text not null default 'blue',
  add column if not exists max_exam_duration_minutes integer not null default 180,
  add column if not exists default_passing_percentage integer not null default 50,
  add column if not exists idle_timeout_minutes integer not null default 30,
  add column if not exists enforce_exam_io_lockdown boolean not null default true,
  add column if not exists require_student_face_verification boolean not null default true,
  add column if not exists allow_demo_seeding boolean not null default true;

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
