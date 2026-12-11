import assert from 'node:assert/strict';
import test from 'node:test';
import {renderToStaticMarkup} from 'react-dom/server';
import {StudentClassesPanel} from '../src/components/student/StudentClassesPanel';
import {StudyGuideStatsPanel} from '../src/components/student/StudyGuideStatsPanel';
import type {ClassSummary} from '../src/types/index';
import {buildStudyGuideStats} from '../src/utils/examLogic';
import fs from 'node:fs';
import path from 'node:path';

test('StudentClassesPanel renders clickable class titles that link or trigger exam filtering', () => {
  const classes: ClassSummary[] = [
    {
      id: 'CLS-OS301',
      name: 'Operating Systems Cohort A',
      subject: 'Operating Systems',
      section: 'Fall',
      description: 'Core kernel and concurrency lab.',
      join_code: 'OS301A',
      teacher_id: 'teacher-1',
      teacher_name: 'Prof. Turing',
      student_count: 24,
      exam_count: 3,
      created_at: '2026-09-01T00:00:00.000Z',
    },
  ];

  const htmlWithCallback = renderToStaticMarkup(
    <StudentClassesPanel
      classes={classes}
      loading={false}
      onClassesChanged={() => {}}
      onOpenClassExams={() => {}}
    />,
  );
  assert.match(htmlWithCallback, /<h3[^>]*><button type="button"[^>]*>Operating Systems Cohort A<\/button><\/h3>/);

  const htmlWithLink = renderToStaticMarkup(
    <StudentClassesPanel classes={classes} loading={false} onClassesChanged={() => {}} />,
  );
  assert.match(htmlWithLink, /<h3[^>]*><a[^>]*href="\/student\/exams"[^>]*>Operating Systems Cohort A<\/a><\/h3>/);
});

test('StudyGuideStatsPanel uses clickable topic and question titles instead of extra filter/open links', () => {
  const stats = buildStudyGuideStats([
    {
      attemptId: 'att-1',
      examTitle: 'Midterm Assessment',
      subject: 'Operating Systems',
      passingPercentage: 60,
      score: 1,
      totalMarks: 2,
      resultsPublished: true,
      submittedAt: '2026-10-12T10:00:00.000Z',
      review: [
        {
          question_id: 'q-1',
          question_type: 'mcq',
          text: 'Which scheduler minimizes average waiting time?',
          options: ['FCFS', 'SJF', 'RR', 'Priority'],
          correct_option: 1,
          chosen_option: 0,
          chosen_text: '',
          accepted_answers: [],
          marks: 2,
          awarded_marks: 0,
          is_correct: false,
          manually_graded: false,
          subject: 'Operating Systems',
          topic: 'CPU Scheduling',
          difficulty: 'medium',
        },
      ],
    },
  ]);

  const html = renderToStaticMarkup(<StudyGuideStatsPanel stats={stats} mode="cumulative" />);
  assert.match(html, /<button type="button" aria-pressed="false"[^>]*>CPU Scheduling<\/button>/);
  assert.match(
    html,
    /<a[^>]*href="\/student\/attempts\/att-1"[^>]*>Which scheduler minimizes average waiting time\?<\/a>/,
  );
  assert.doesNotMatch(html, /Open Exam Result/);
  assert.doesNotMatch(html, /missed question\(s\)/);
});

test('Dashboards remove redundant action buttons in favor of clickable titles', () => {
  const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8');

  const studentDash = read('src/components/student/StudentDashboard.tsx');
  assert.doesNotMatch(studentDash, /<span>Start Exam<\/span>/);
  assert.doesNotMatch(studentDash, /<span>Resume Exam<\/span>/);
  assert.doesNotMatch(studentDash, /'View Result' : 'View Receipt'/);
  assert.doesNotMatch(studentDash, /'View Answers' : 'View Receipt'/);
  assert.doesNotMatch(studentDash, /Classes &rarr;/);
  assert.doesNotMatch(studentDash, /History &rarr;/);

  const teacherDash = read('src/components/teacher/TeacherDashboard.tsx');
  assert.doesNotMatch(teacherDash, /Manage &rarr;/);
  assert.doesNotMatch(teacherDash, /Review &rarr;/);
  assert.doesNotMatch(teacherDash, />\s*Questions\s*<\/button>/);
  assert.doesNotMatch(teacherDash, />\s*Cheat Report\s*<\/button>/);
  assert.doesNotMatch(teacherDash, /<Edit3\b/);

  const teacherClasses = read('src/components/teacher/TeacherClassesPanel.tsx');
  assert.doesNotMatch(teacherClasses, /Hide Roster/);
  assert.match(teacherClasses, /aria-expanded=\{rosterOpen\}/);

  const questionBank = read('src/components/teacher/QuestionBankPanel.tsx');
  assert.doesNotMatch(questionBank, /<Edit3\b/);
});
