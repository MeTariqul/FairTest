import type { VercelRequest, VercelResponse } from '@vercel/node';

const DEFAULT_SETTINGS = {
  maintenance_mode: false,
  maintenance_message: '',
  allow_public_registration: true,
  allow_teacher_requests: true,
  enforce_single_student_session: true,
  evidence_retention_days: 90,
  mail_daily_quota_limit: 200,
  mail_rate_limit_per_minute: 10,
  portal_title: 'FairTest',
  support_email: '',
  announcement_banner: '',
  accent_theme: 'indigo',
  max_exam_duration_minutes: 180,
  default_passing_percentage: 60,
  idle_timeout_minutes: 30,
  enforce_exam_io_lockdown: true,
  require_student_face_verification: false,
  allow_demo_seeding: false,
  updated_at: new Date().toISOString(),
};

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'GET') {
    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  }

  return res.status(200).json({
    ok: true,
    ...DEFAULT_SETTINGS,
  });
}