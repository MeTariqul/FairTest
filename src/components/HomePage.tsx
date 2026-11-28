import {ArrowRight, Check, Lock} from 'lucide-react';
import {AppLink} from './AppLink';
import {BrandLogo} from './BrandLogo';

export function HomePage({
  onOpenPortal,
}: {
  onOpenPortal?: (preferredTab?: 'login' | 'register' | 'class_login') => void;
}) {
  return (
    <div className="min-h-dvh bg-slate-50 text-slate-900 flex flex-col">
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur-xs">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 h-16 flex items-center justify-between gap-6">
          <a
            href="#top"
            className="whitespace-nowrap shrink-0"
            aria-label="FairTest Home"
          >
            <BrandLogo />
          </a>

          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-600" aria-label="Page sections">
            <a
              href="#overview"
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              Overview
            </a>
            <a
              href="#anticheat"
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              Anti-Cheat
            </a>
            <a
              href="#comparison"
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              Comparison
            </a>
            <a
              href="#architecture"
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              Architecture
            </a>
          </nav>

          <div className="flex items-center gap-4 shrink-0">
            <AppLink
              to="/register"
              onClick={() => onOpenPortal?.('register')}
              className="hidden sm:inline text-xs font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap transition-colors"
            >
              Register
            </AppLink>
            <AppLink
              to="/login"
              onClick={() => onOpenPortal?.('login')}
              className="min-h-[40px] inline-flex items-center justify-center px-4 py-2 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 transition-colors whitespace-nowrap shrink-0"
            >
              Open Exam Portal
            </AppLink>
          </div>
        </div>
      </header>

      <main id="top" className="flex-1">
        {/* Hero & Scope */}
        <section className="border-b border-slate-200 bg-white">
          <div className="mx-auto max-w-6xl px-4 sm:px-6 py-12 lg:py-20 grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-center">
            <div className="lg:col-span-7 flex flex-col justify-between gap-7">
              <div className="space-y-4">
                <p className="text-xs font-medium text-slate-500">
                  Virtual Exam System with Built-in Anti-Cheat
                </p>
                <h1 className="font-display text-[clamp(2.125rem,3.8vw,3.25rem)] leading-[1.1] font-bold tracking-tight text-slate-900 [text-wrap:balance]">
                  Fair, browser-based online exams without desktop bloat
                </h1>
                <p className="text-base leading-relaxed text-slate-600 max-w-xl">
                  Teachers organize classes, schedule timed assessments, and review evidence-backed
                  Cheat Reports. Students take shuffled exams in a monitored browser session with
                  server-anchored timers and instant grading.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-5 pt-1">
                <AppLink
                  to="/login"
                  onClick={() => onOpenPortal?.('login')}
                  className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-blue-800 transition-colors whitespace-nowrap shrink-0"
                >
                  <span>Launch Exam Portal</span>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </AppLink>
                <AppLink
                  to="/register"
                  onClick={() => onOpenPortal?.('register')}
                  className="text-sm font-medium text-slate-700 hover:text-slate-900 underline underline-offset-4 whitespace-nowrap shrink-0 transition-colors"
                >
                  Create account
                </AppLink>
              </div>
            </div>

            <aside className="lg:col-span-5 bg-slate-50 border border-slate-200 rounded-xl p-6 sm:p-7">
              <h2 className="font-display text-sm font-semibold text-slate-900">
                System Capabilities
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Verifiable audit trails across every assessment.
              </p>

              <dl className="mt-5 divide-y divide-slate-200 border-t border-slate-200">
                <div className="py-3">
                  <dt className="text-xs font-semibold text-slate-900">
                    01. Class-Scoped &amp; Join Code Access
                  </dt>
                  <dd className="text-xs text-slate-600 mt-1 leading-relaxed">
                    Restrict exams to enrolled classes or share a Class ID and Join Code for direct
                    session entry.
                  </dd>
                </div>
                <div className="py-3">
                  <dt className="text-xs font-semibold text-slate-900">
                    02. Server-Anchored Exam Timer
                  </dt>
                  <dd className="text-xs text-slate-600 mt-1 leading-relaxed">
                    Start timestamps persist in PostgreSQL so page reloads preserve the exact
                    remaining countdown.
                  </dd>
                </div>
                <div className="py-3">
                  <dt className="text-xs font-semibold text-slate-900">
                    03. Per-Attempt Shuffling &amp; Grading
                  </dt>
                  <dd className="text-xs text-slate-600 mt-1 leading-relaxed">
                    Question order and A–D options randomize independently per student across MCQ,
                    True/False, and Short Answer items.
                  </dd>
                </div>
                <div className="pt-3">
                  <dt className="text-xs font-semibold text-slate-900">
                    04. Guided Risk Scoring &amp; Exports
                  </dt>
                  <dd className="text-xs text-slate-600 mt-1 leading-relaxed">
                    Weighted browser and webcam signals generate structured risk scores with CSV and
                    printable PDF reports.
                  </dd>
                </div>
              </dl>
            </aside>
          </div>
        </section>

        {/* Problem Statement & Role Workflows */}
        <section id="overview" className="mx-auto max-w-6xl px-4 sm:px-6 py-12 sm:py-16 space-y-12">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start border-b border-slate-200 pb-10">
            <div className="lg:col-span-4">
              <p className="text-xs font-medium text-slate-500">Problem &amp; Motivation</p>
              <h2 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 mt-1 [text-wrap:balance]">
                Why online assessments need built-in evidence
              </h2>
            </div>
            <div className="lg:col-span-8 grid grid-cols-1 sm:grid-cols-2 gap-8 text-sm leading-relaxed text-slate-600">
              <p>
                During unsupervised online quizzes, the same failure modes repeat: students leave
                the exam tab to look up answers, share static question numbers in group chats when
                everyone receives the same order, or manipulate client-only timers by refreshing the
                page. When a teacher suspects misconduct later, basic quiz forms leave no timeline
                of what happened.
              </p>
              <p>
                FairTest gives departments verifiable browser-based proctoring and clear audit
                evidence without invasive desktop software. The system logs browser focus,
                fullscreen exits, clipboard shortcuts, and optional webcam checks with multi-angle
                face matching into an evidence-backed report for instructor review.
              </p>
            </div>
          </div>

          <div className="space-y-6">
            <div>
              <p className="text-xs font-medium text-slate-500">Core User Workflows</p>
              <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900 mt-1">
                Separate interfaces for every participant
              </h2>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 bg-white border border-slate-200 rounded-xl divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
              <div className="p-6 space-y-3">
                <p className="text-xs font-mono font-semibold text-blue-700 tabular-nums">
                  01. Student Portal
                </p>
                <h3 className="font-display text-lg font-semibold text-slate-900">
                  Timed Exam &amp; History
                </h3>
                <p className="text-sm leading-relaxed text-slate-600">
                  Students view open exam windows, acknowledge monitoring rules before starting,
                  answer shuffled MCQ, True/False, and Short-Answer questions with Flag-for-Review
                  navigation, resume safely on reload, receive in-app notifications when grades
                  publish, and export results to CSV or PDF.
                </p>
              </div>

              <div className="p-6 space-y-3">
                <p className="text-xs font-mono font-semibold text-blue-700 tabular-nums">
                  02. Teacher Workspace
                </p>
                <h3 className="font-display text-lg font-semibold text-slate-900">
                  Authoring, Analytics &amp; Review
                </h3>
                <p className="text-sm leading-relaxed text-slate-600">
                  Teachers build and clone exams, curate a reusable Question Bank, hold or publish
                  grades, manually grade short answers, inspect per-question difficulty analytics,
                  and record final integrity rulings backed by violation timelines and snapshots.
                </p>
              </div>

              <div className="p-6 space-y-3">
                <p className="text-xs font-mono font-semibold text-blue-700 tabular-nums">
                  03. Admin Console
                </p>
                <h3 className="font-display text-lg font-semibold text-slate-900">
                  Roles, Sessions &amp; Audit Log
                </h3>
                <p className="text-sm leading-relaxed text-slate-600">
                  Administrators oversee account creation, assign Admin, Teacher, or Student roles,
                  revoke locked single-login student sessions, manage department question banks,
                  and inspect a chronological system-wide Audit Log.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* Anti-Cheat Matrix & Risk Model */}
        <section id="anticheat" className="border-y border-slate-200 bg-white py-12 sm:py-16">
          <div className="mx-auto max-w-6xl px-4 sm:px-6 space-y-10">
            <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6">
              <div className="max-w-2xl">
                <p className="text-xs font-medium text-slate-500">Anti-Cheat Design</p>
                <h2 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 mt-1 [text-wrap:balance]">
                  Browser safeguards paired with weighted risk scoring
                </h2>
                <p className="text-sm text-slate-600 mt-2 leading-relaxed">
                  Every suspicious event is recorded on the backend with an exact timestamp. Default
                  starting thresholds classify attempts as 0–5 Low, 6–12 Medium, and 13+ High risk,
                  and teachers can customize both weights and thresholds for each exam.
                </p>
              </div>
              <div className="text-xs text-slate-600 font-mono tabular-nums border border-slate-200 bg-slate-50 rounded-lg px-4 py-3 shrink-0">
                Default Risk Guide: 0–5 Low · 6–12 Medium · 13+ High
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
              <table className="w-full min-w-[640px] text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-500">
                    <th className="py-3.5 px-5">Protection Module</th>
                    <th className="py-3.5 px-5">Mechanism</th>
                    <th className="py-3.5 px-5 text-right">Default Weight</th>
                    <th className="py-3.5 px-5">Enforcement</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 text-sm">
                  <tr>
                    <td className="py-3.5 px-5 font-medium text-slate-900">
                      Tab Switch &amp; Window Blur
                    </td>
                    <td className="py-3.5 px-5 text-slate-600">
                      Page Visibility API and window blur listeners detect switching away from the
                      exam tab.
                    </td>
                    <td className="py-3.5 px-5 text-right font-mono tabular-nums text-slate-900">
                      +3 pts
                    </td>
                    <td className="py-3.5 px-5 text-slate-600">Logged with warning counter</td>
                  </tr>
                  <tr>
                    <td className="py-3.5 px-5 font-medium text-slate-900">
                      Forced Fullscreen Guard
                    </td>
                    <td className="py-3.5 px-5 text-slate-600">
                      Fullscreen API tracks whenever a student exits fullscreen mode mid-attempt.
                    </td>
                    <td className="py-3.5 px-5 text-right font-mono tabular-nums text-slate-900">
                      +3 pts
                    </td>
                    <td className="py-3.5 px-5 text-slate-600">Prompts return to fullscreen</td>
                  </tr>
                  <tr>
                    <td className="py-3.5 px-5 font-medium text-slate-900">
                      Clipboard &amp; Shortcut Block
                    </td>
                    <td className="py-3.5 px-5 text-slate-600">
                      Intercepts copy, cut, paste, right-click context menu, and common DevTools
                      shortcuts.
                    </td>
                    <td className="py-3.5 px-5 text-right font-mono tabular-nums text-slate-900">
                      +1 pt
                    </td>
                    <td className="py-3.5 px-5 text-slate-600">Blocked &amp; logged on attempt</td>
                  </tr>
                  <tr>
                    <td className="py-3.5 px-5 font-medium text-slate-900">
                      Privacy-First Webcam Face Check
                    </td>
                    <td className="py-3.5 px-5 text-slate-600">
                      Runs face detection locally in the browser when enabled by the teacher; normal
                      frames are discarded on-device and only flagged moments are saved on the
                      server for 30 days.
                    </td>
                    <td className="py-3.5 px-5 text-right font-mono tabular-nums text-slate-900">
                      +2 / +4 pts
                    </td>
                    <td className="py-3.5 px-5 text-slate-600">
                      +2 no face · +4 multiple faces
                    </td>
                  </tr>
                  <tr>
                    <td className="py-3.5 px-5 font-medium text-slate-900">
                      Auto-Submit Violation Limit
                    </td>
                    <td className="py-3.5 px-5 text-slate-600">
                      Tracks cumulative violations against the exam&rsquo;s configurable threshold
                      (default 3 warnings).
                    </td>
                    <td className="py-3.5 px-5 text-right font-mono tabular-nums text-slate-500">
                      —
                    </td>
                    <td className="py-3.5 px-5 text-slate-600">
                      Auto-submits &amp; flags attempt
                    </td>
                  </tr>
                  <tr>
                    <td className="py-3.5 px-5 font-medium text-slate-900">
                      Single Active Student Session
                    </td>
                    <td className="py-3.5 px-5 text-slate-600">
                      Checks active database session locks on student login to prevent parallel
                      sign-ins from another browser or device.
                    </td>
                    <td className="py-3.5 px-5 text-right font-mono tabular-nums text-slate-500">
                      —
                    </td>
                    <td className="py-3.5 px-5 text-slate-600">Blocks second login (409)</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </section>

        {/* Literature Comparison Table */}
        <section id="comparison" className="mx-auto max-w-6xl px-4 sm:px-6 py-12 sm:py-16 space-y-6">
          <div className="max-w-2xl">
            <p className="text-xs font-medium text-slate-500">Tool Comparison</p>
            <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900 mt-1">
              How this system compares to existing options
            </h2>
            <p className="text-sm text-slate-600 mt-1.5">
              Summary from the project proposal comparing simple quiz forms, heavy LMS plugins,
              commercial proctoring software, and FairTest.
            </p>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
            <table className="w-full min-w-[680px] text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-500">
                  <th className="py-3.5 px-5">Capability</th>
                  <th className="py-3.5 px-5">Google Forms</th>
                  <th className="py-3.5 px-5">Moodle Quiz</th>
                  <th className="py-3.5 px-5">Paid Proctoring</th>
                  <th className="py-3.5 px-5 text-blue-800 bg-blue-50/70">FairTest</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-sm">
                <tr>
                  <td className="py-3.5 px-5 font-medium text-slate-900">Server-checked timer</td>
                  <td className="py-3.5 px-5 text-slate-600">Limited</td>
                  <td className="py-3.5 px-5 text-slate-600">Yes</td>
                  <td className="py-3.5 px-5 text-slate-600">Yes</td>
                  <td className="py-3.5 px-5 font-semibold text-blue-800 bg-blue-50/40">
                    <span className="inline-flex items-center gap-1.5">
                      <Check className="h-4 w-4 shrink-0" aria-hidden="true" />
                      Yes
                    </span>
                  </td>
                </tr>
                <tr>
                  <td className="py-3.5 px-5 font-medium text-slate-900">Shuffle per student</td>
                  <td className="py-3.5 px-5 text-slate-600">Basic</td>
                  <td className="py-3.5 px-5 text-slate-600">Yes</td>
                  <td className="py-3.5 px-5 text-slate-600">Depends</td>
                  <td className="py-3.5 px-5 font-semibold text-blue-800 bg-blue-50/40">
                    <span className="inline-flex items-center gap-1.5">
                      <Check className="h-4 w-4 shrink-0" aria-hidden="true" />
                      Yes (questions &amp; options)
                    </span>
                  </td>
                </tr>
                <tr>
                  <td className="py-3.5 px-5 font-medium text-slate-900">Tab-switch detection</td>
                  <td className="py-3.5 px-5 text-slate-600">No</td>
                  <td className="py-3.5 px-5 text-slate-600">Plugin needed</td>
                  <td className="py-3.5 px-5 text-slate-600">Yes</td>
                  <td className="py-3.5 px-5 font-semibold text-blue-800 bg-blue-50/40">
                    <span className="inline-flex items-center gap-1.5">
                      <Check className="h-4 w-4 shrink-0" aria-hidden="true" />
                      Yes
                    </span>
                  </td>
                </tr>
                <tr>
                  <td className="py-3.5 px-5 font-medium text-slate-900">Webcam snapshots</td>
                  <td className="py-3.5 px-5 text-slate-600">No</td>
                  <td className="py-3.5 px-5 text-slate-600">Plugin needed</td>
                  <td className="py-3.5 px-5 text-slate-600">Yes (mandatory)</td>
                  <td className="py-3.5 px-5 font-semibold text-blue-800 bg-blue-50/40">
                    <span className="inline-flex items-center gap-1.5">
                      <Check className="h-4 w-4 shrink-0" aria-hidden="true" />
                      Yes (optional per exam)
                    </span>
                  </td>
                </tr>
                <tr>
                  <td className="py-3.5 px-5 font-medium text-slate-900">Teacher cheat report</td>
                  <td className="py-3.5 px-5 text-slate-600">No</td>
                  <td className="py-3.5 px-5 text-slate-600">Limited</td>
                  <td className="py-3.5 px-5 text-slate-600">Yes</td>
                  <td className="py-3.5 px-5 font-semibold text-blue-800 bg-blue-50/40">
                    <span className="inline-flex items-center gap-1.5">
                      <Check className="h-4 w-4 shrink-0" aria-hidden="true" />
                      Yes (timeline &amp; risk score)
                    </span>
                  </td>
                </tr>
                <tr>
                  <td className="py-3.5 px-5 font-medium text-slate-900">Department cost</td>
                  <td className="py-3.5 px-5 text-slate-600">Free</td>
                  <td className="py-3.5 px-5 text-slate-600">Free, needs server</td>
                  <td className="py-3.5 px-5 text-slate-600">Paid per seat</td>
                  <td className="py-3.5 px-5 font-semibold text-blue-800 bg-blue-50/40">
                    Free &amp; self-hosted
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        {/* System Architecture & Capabilities */}
        <section id="architecture" className="border-t border-slate-200 bg-white py-12 sm:py-16">
          <div className="mx-auto max-w-6xl px-4 sm:px-6 space-y-14">
            <div className="space-y-6">
              <div>
                <p className="text-xs font-medium text-slate-500">Three-Layer Architecture</p>
                <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900 mt-1">
                  Browser client, Supabase Auth &amp; RLS, and PostgreSQL
                </h2>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 border border-slate-200 rounded-xl divide-y md:divide-y-0 md:divide-x divide-slate-200 bg-slate-50">
                <div className="p-6 space-y-2">
                  <p className="text-xs font-mono font-semibold text-slate-500">
                    Layer 01 · Presentation
                  </p>
                  <h3 className="font-display text-base font-bold text-slate-900">
                    Web Interface &amp; Monitor
                  </h3>
                  <p className="text-sm text-slate-600 leading-relaxed">
                    Responsive React, HTML, CSS, and TypeScript views for Admin, Teacher, and
                    Student roles, paired with browser visibility, fullscreen, clipboard, and
                    webcam face-matching hooks.
                  </p>
                </div>

                <div className="p-6 space-y-2">
                  <p className="text-xs font-mono font-semibold text-slate-500">
                    Layer 02 · Security &amp; Auth
                  </p>
                  <h3 className="font-display text-base font-bold text-slate-900">
                    Supabase Auth &amp; Row-Level Security
                  </h3>
                  <p className="text-sm text-slate-600 leading-relaxed">
                    Authenticated user sessions paired with PostgreSQL Row-Level Security enforcing
                    role permissions, isolated answer keys, per-attempt shuffling, and immutable
                    audit trails.
                  </p>
                </div>

                <div className="p-6 space-y-2">
                  <p className="text-xs font-mono font-semibold text-slate-500">
                    Layer 03 · Persistence
                  </p>
                  <h3 className="font-display text-base font-bold text-slate-900">
                    PostgreSQL &amp; Evidence Store
                  </h3>
                  <p className="text-sm text-slate-600 leading-relaxed">
                    Relational tables connecting profiles, private face descriptors, classes, exams,
                    subject-wise question banks, attempts, violations, and flagged snapshots.
                  </p>
                </div>
              </div>
            </div>

            <div className="border-t border-slate-200 pt-10 flex flex-col md:flex-row md:items-center justify-between gap-6">
              <div className="space-y-2.5 max-w-2xl">
                <div className="flex items-center gap-2 text-slate-900">
                  <Lock className="h-4 w-4 text-blue-700 shrink-0" aria-hidden="true" />
                  <h3 className="font-display text-lg font-bold">
                    Privacy Boundaries &amp; Assessment Capabilities
                  </h3>
                </div>
                <p className="text-sm leading-relaxed text-slate-600">
                  FairTest informs students of active proctoring rules prior to exam start, keeps
                  routine camera frames local in the browser, retains flagged moments for 30 days
                  before purge, and supports MCQ, True/False, and Short-Answer grading, class
                  cohorts, question-difficulty analytics, held-result review, PDF reports, and
                  immutable Admin audit logs.
                </p>
              </div>
              <div className="shrink-0">
                <AppLink
                  to="/login"
                  onClick={() => onOpenPortal?.('login')}
                  className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-5 py-2.5 text-xs font-semibold text-white hover:bg-blue-800 transition-colors whitespace-nowrap shrink-0"
                >
                  <span>Try the Live System</span>
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </AppLink>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-slate-200 bg-slate-50">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 py-8 flex flex-col sm:flex-row sm:items-center justify-between gap-4 text-xs text-slate-500">
          <div className="flex flex-wrap items-center gap-2.5">
            <BrandLogo size="sm" />
            <span aria-hidden="true">·</span>
            <span>Virtual Exam System with Built-in Anti-Cheat</span>
          </div>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
            <a href="#overview" className="py-1.5 inline-flex items-center hover:text-slate-900 hover:underline underline-offset-4 transition-colors">
              Overview
            </a>
            <a href="#anticheat" className="py-1.5 inline-flex items-center hover:text-slate-900 hover:underline underline-offset-4 transition-colors">
              Anti-Cheat
            </a>
            <a href="#architecture" className="py-1.5 inline-flex items-center hover:text-slate-900 hover:underline underline-offset-4 transition-colors">
              Architecture
            </a>
            <AppLink
              to="/login"
              onClick={() => onOpenPortal?.('login')}
              className="py-1.5 inline-flex items-center font-semibold text-blue-700 hover:underline underline-offset-4"
            >
              Open Exam Portal
            </AppLink>
          </div>
        </div>
      </footer>
    </div>
  );
}
