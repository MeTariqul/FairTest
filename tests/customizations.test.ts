import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_USER_PREFERENCES,
  extractTeacherExamDefaults,
  getLandingSectionOptionsForRole,
  normalizeUserPreferences,
  resolveAccentTheme,
  resolvePreferredLandingPath,
} from '../src/utils/preferences.ts';
import {
  DEFAULT_SERVER_SETTINGS,
  clampServerSettingsPatch,
  toPublicServerPolicy,
} from '../src/utils/rbac.ts';
import {formatDateTime, setDisplayTimeFormat, setDisplayTimezone} from '../src/utils/examLogic.ts';

test('normalizeUserPreferences enforces defaults, bounds, max duration cap, and risk threshold monotonicity', () => {
  const defaults = normalizeUserPreferences(undefined, {
    max_exam_duration_minutes: 90,
    default_passing_percentage: 65,
  });
  assert.equal(defaults.default_passing_percentage, 65);
  assert.equal(defaults.default_exam_duration, 30);
  assert.equal(defaults.time_format, '12h');
  assert.equal(defaults.accent_color, 'default');
  assert.equal(defaults.study_goal_percentage, 75);

  const clamped = normalizeUserPreferences(
    {
      default_exam_duration: 240,
      default_max_violations: 99,
      default_passing_percentage: -10,
      study_goal_percentage: 10,
      exam_font_size: 'xlarge',
      font_scale: 'large',
      time_format: '24h',
      accent_color: 'emerald',
      reduced_motion: true,
      confirm_before_submit: false,
      show_question_palette: false,
      default_risk_thresholds: {low_max: 15, medium_max: 8},
      default_weights: {
        tab_switch: 50,
        exit_fullscreen: -4,
        no_face: 2,
        multiple_faces: 4,
        copy_paste: 1,
        face_mismatch: 4,
        mouse_anomaly: 2,
        network_io: 5,
      },
      default_results_filter: 'high',
    },
    {max_exam_duration_minutes: 90},
  );

  assert.equal(clamped.default_exam_duration, 90);
  assert.equal(clamped.default_max_violations, 20);
  assert.equal(clamped.default_passing_percentage, 0);
  assert.equal(clamped.study_goal_percentage, 40);
  assert.equal(clamped.exam_font_size, 'xlarge');
  assert.equal(clamped.font_scale, 'large');
  assert.equal(clamped.time_format, '24h');
  assert.equal(clamped.accent_color, 'emerald');
  assert.equal(clamped.reduced_motion, true);
  assert.equal(clamped.confirm_before_submit, false);
  assert.equal(clamped.show_question_palette, false);
  assert.equal(clamped.default_risk_thresholds?.low_max, 15);
  assert.equal(clamped.default_risk_thresholds?.medium_max, 16);
  assert.equal(clamped.default_weights?.tab_switch, 20);
  assert.equal(clamped.default_weights?.exit_fullscreen, 0);
  assert.equal(clamped.default_weights?.network_io, 5);
  assert.equal(clamped.default_results_filter, 'high');
});

test('resolvePreferredLandingPath keeps each role inside its allowed routes', () => {
  assert.equal(resolvePreferredLandingPath('admin', {default_landing_section: '/admin/server'}), '/admin/server');
  assert.equal(resolvePreferredLandingPath('admin', {default_landing_section: '/teacher/bank'}), '/admin/users');
  assert.equal(resolvePreferredLandingPath('teacher', {default_landing_section: '/teacher/results'}), '/teacher/results');
  assert.equal(resolvePreferredLandingPath('teacher', {default_landing_section: '/admin/audit'}), '/teacher/exams');
  assert.equal(resolvePreferredLandingPath('student', {default_landing_section: '/student/history'}), '/student/history');
  assert.equal(resolvePreferredLandingPath('student', {default_landing_section: '/admin/server'}), '/student/exams');

  assert.ok(getLandingSectionOptionsForRole('admin').some((o) => o.value === '/admin/server'));
  assert.ok(getLandingSectionOptionsForRole('teacher').some((o) => o.value === '/teacher/bank'));
  assert.ok(getLandingSectionOptionsForRole('student').some((o) => o.value === '/student/classes'));
});

test('resolveAccentTheme inherits server theme on default and honors explicit user override', () => {
  assert.equal(resolveAccentTheme({accent_color: 'default'}, {accent_theme: 'indigo'}), 'indigo');
  assert.equal(resolveAccentTheme({accent_color: 'emerald'}, {accent_theme: 'indigo'}), 'emerald');
  assert.equal(resolveAccentTheme(undefined, undefined), 'blue');
});

test('extractTeacherExamDefaults derives complete exam form defaults clamped to server policy', () => {
  const defaults = extractTeacherExamDefaults(
    {
      ...DEFAULT_USER_PREFERENCES,
      default_exam_duration: 150,
      default_max_violations: 5,
      default_passing_percentage: 70,
      default_require_webcam: false,
      default_results_published: false,
      default_visibility_mode: 'class_code',
      default_proctoring_config: {
        detect_tab_switch: true,
        detect_fullscreen_exit: false,
        detect_copy_paste: true,
        detect_no_face: false,
        detect_multiple_faces: true,
        detect_face_match: true,
        detect_mouse_behavior: false,
      },
    },
    {max_exam_duration_minutes: 120},
  );

  assert.equal(defaults.duration_minutes, 120);
  assert.equal(defaults.max_violations, 5);
  assert.equal(defaults.passing_percentage, 70);
  assert.equal(defaults.require_webcam, false);
  assert.equal(defaults.results_published, false);
  assert.equal(defaults.visibility_mode, 'class_code');
  assert.equal(defaults.proctoring_config.detect_fullscreen_exit, false);
  assert.equal(defaults.proctoring_config.detect_mouse_behavior, false);
  assert.equal(defaults.proctoring_config.detect_tab_switch, true);
});

test('formatDateTime respects global and explicit 12h/24h time format setting', () => {
  setDisplayTimezone('UTC');
  const sampleIso = '2026-06-15T18:05:00.000Z';

  setDisplayTimeFormat('24h');
  const formatted24 = formatDateTime(sampleIso);
  assert.match(formatted24, /18:05/);

  setDisplayTimeFormat('12h');
  const formatted12 = formatDateTime(sampleIso);
  assert.match(formatted12, /06:05|6:05/);

  setDisplayTimezone(null);
  setDisplayTimeFormat('12h');
});

test('clampServerSettingsPatch validates admin customization controls and exports to public policy', () => {
  const badEmail = clampServerSettingsPatch({support_email: 'not-an-email'}, DEFAULT_SERVER_SETTINGS);
  assert.equal(badEmail.ok, false);

  const badTheme = clampServerSettingsPatch({accent_theme: 'neon-pink'}, DEFAULT_SERVER_SETTINGS);
  assert.equal(badTheme.ok, false);

  const badLockdown = clampServerSettingsPatch(
    {enforce_exam_io_lockdown: 'false'},
    DEFAULT_SERVER_SETTINGS,
  );
  assert.equal(badLockdown.ok, false);

  const valid = clampServerSettingsPatch(
    {
      portal_title: '  Acme Assessment Portal  ',
      support_email: 'proctor@acme.edu',
      announcement_banner: 'Finals week rules are active.',
      accent_theme: 'indigo',
      max_exam_duration_minutes: 999,
      default_passing_percentage: 60,
      idle_timeout_minutes: 45,
      enforce_exam_io_lockdown: false,
      require_student_face_verification: false,
      allow_demo_seeding: false,
    },
    DEFAULT_SERVER_SETTINGS,
  );
  assert.equal(valid.ok, true);
  if (valid.ok) {
    const policy = toPublicServerPolicy(valid.next);
    assert.equal(policy.portal_title, 'Acme Assessment Portal');
    assert.equal(policy.support_email, 'proctor@acme.edu');
    assert.equal(policy.announcement_banner, 'Finals week rules are active.');
    assert.equal(policy.accent_theme, 'indigo');
    assert.equal(policy.max_exam_duration_minutes, 360);
    assert.equal(policy.default_passing_percentage, 60);
    assert.equal(policy.idle_timeout_minutes, 45);
    assert.equal(policy.enforce_exam_io_lockdown, false);
    assert.equal(policy.require_student_face_verification, false);
    assert.equal(policy.allow_demo_seeding, false);
  }
});

test('migration 0007_customization_options.sql and schema.sql define all institution customization columns', () => {
  const rootDir = process.cwd();
  const mig0007 = fs.readFileSync(
    path.join(rootDir, 'supabase', 'migrations', '0007_customization_options.sql'),
    'utf8',
  );
  const schemaSql = fs.readFileSync(path.join(rootDir, 'supabase', 'schema.sql'), 'utf8');

  const expectedCols = [
    'portal_title',
    'support_email',
    'announcement_banner',
    'accent_theme',
    'max_exam_duration_minutes',
    'default_passing_percentage',
    'idle_timeout_minutes',
    'enforce_exam_io_lockdown',
    'require_student_face_verification',
    'allow_demo_seeding',
  ];

  for (const sql of [mig0007, schemaSql]) {
    assert.equal((sql.match(/\$\$/g) || []).length % 2, 0);
    for (const col of expectedCols) {
      assert.ok(sql.includes(col), `Expected column ${col} in SQL`);
    }
    assert.match(sql, /get_public_server_policy/i);
  }
});
