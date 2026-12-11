export type CustomMailCategory =
  | 'custom'
  | 'exam_invite'
  | 'results_published'
  | 'retake_granted'
  | 'integrity_notice'
  | 'account_notice';

export type MailPriority = 'normal' | 'high';
export type MailDeliveryMode = 'individual' | 'bcc' | 'to';

export interface CustomMailTemplatePreset {
  category: CustomMailCategory;
  label: string;
  description: string;
  defaultSubject: string;
  defaultMessage: string;
  defaultPriority: MailPriority;
  defaultActionLabel: string;
}

export const CUSTOM_MAIL_CATEGORIES: CustomMailTemplatePreset[] = [
  {
    category: 'custom',
    label: 'Custom Message',
    description: 'Write any custom announcement, reminder, or direct notice.',
    defaultSubject: 'Important Update from FairTest',
    defaultMessage:
      'Hello,\n\nPlease review the latest update regarding your upcoming coursework and assessment schedule.\n\nBest regards,',
    defaultPriority: 'normal',
    defaultActionLabel: 'Open FairTest Portal',
  },
  {
    category: 'exam_invite',
    label: 'Exam Invitation & Join Details',
    description: 'Share exam window, duration, Class ID, and Join Code with students.',
    defaultSubject: 'Exam Scheduled: Review Session Window & Join Instructions',
    defaultMessage:
      'Hello,\n\nYour upcoming online exam is scheduled on FairTest. Please sign in at least 10 minutes before the window opens, check your camera/microphone if proctoring is enabled, and keep your Class ID and Join Code ready.',
    defaultPriority: 'high',
    defaultActionLabel: 'Open Exam Portal',
  },
  {
    category: 'results_published',
    label: 'Results Published',
    description: 'Notify students that verified scores and answer reviews are live.',
    defaultSubject: 'Exam Results Published on FairTest',
    defaultMessage:
      'Hello,\n\nYour exam results and question-by-question review have been published. Sign in to inspect your score, study guide analytics, and feedback.',
    defaultPriority: 'normal',
    defaultActionLabel: 'View Exam History',
  },
  {
    category: 'retake_granted',
    label: 'Exam Retake Enabled',
    description: 'Inform a student that an instructor unlocked a fresh exam retake.',
    defaultSubject: 'Exam Retake Approved on FairTest',
    defaultMessage:
      'Hello,\n\nYour instructor has enabled a retake for your exam attempt. You may now sign in to start a fresh monitored session.',
    defaultPriority: 'high',
    defaultActionLabel: 'Start Exam Retake',
  },
  {
    category: 'integrity_notice',
    label: 'Proctoring & Integrity Notice',
    description: 'Send a formal integrity review update or proctoring reminder.',
    defaultSubject: 'Proctoring & Integrity Review Update',
    defaultMessage:
      'Hello,\n\nAn instructor has reviewed your recent exam telemetry and updated your attempt status. Please log in to review the feedback and next steps.',
    defaultPriority: 'high',
    defaultActionLabel: 'View Attempt Report',
  },
  {
    category: 'account_notice',
    label: 'Account & System Notice',
    description: 'Send onboarding instructions, registration help, or maintenance notices.',
    defaultSubject: 'FairTest Account & Workspace Notice',
    defaultMessage:
      'Hello,\n\nPlease verify your FairTest account profile and ensure your biometric face registration is up to date before your next scheduled exam.',
    defaultPriority: 'normal',
    defaultActionLabel: 'Open Profile Settings',
  },
];

const EMAIL_PATTERN = /^[^\s@<>()[\]\\,;:"']+@[^\s@<>()[\]\\,;:"']+\.[^\s@<>()[\]\\,;:"']{2,}$/i;

export function normalizeEmailAddress(raw: string): string {
  return String(raw || '')
    .trim()
    .toLowerCase();
}

export function isValidEmailAddress(raw: string): boolean {
  const clean = normalizeEmailAddress(raw);
  if (!clean || clean.length > 254) return false;
  if (/[\r\n]/.test(clean)) return false;
  return EMAIL_PATTERN.test(clean);
}

export function parseRecipientEmailList(rawInput: string | string[], maxCount = 100): {
  valid: string[];
  invalid: string[];
} {
  const tokens = Array.isArray(rawInput)
    ? rawInput
    : String(rawInput || '').split(/[\s,;]+/);

  const seen = new Set<string>();
  const valid: string[] = [];
  const invalid: string[] = [];

  for (const token of tokens) {
    const clean = normalizeEmailAddress(token);
    if (!clean) continue;
    if (isValidEmailAddress(clean)) {
      if (!seen.has(clean)) {
        seen.add(clean);
        if (valid.length < maxCount) {
          valid.push(clean);
        }
      }
    } else if (!invalid.includes(clean)) {
      invalid.push(clean);
    }
  }

  return {valid, invalid};
}

export function maskEmailAddress(raw: string): string {
  const clean = normalizeEmailAddress(raw);
  const at = clean.indexOf('@');
  if (at <= 0) return '';
  const local = clean.slice(0, at);
  const domain = clean.slice(at + 1);
  if (local.length <= 2) {
    return `${local[0] || '*'}***@${domain}`;
  }
  return `${local.slice(0, 2)}***@${domain}`;
}

export function escapeMailHtml(input: string): string {
  return String(input || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function sanitizeSafeHttpUrl(rawUrl: string | null | undefined): string | null {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed || trimmed.length > 2000) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export function sanitizeHeaderText(raw: string, maxLength = 200): string {
  return String(raw || '')
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

const CATEGORY_SENDER_LABELS: Record<CustomMailCategory, string> = {
  custom: 'Notifications',
  exam_invite: 'Exam Invitations',
  results_published: 'Exam Results',
  retake_granted: 'Retake Approvals',
  integrity_notice: 'Integrity & Proctoring',
  account_notice: 'Account & Security',
};

function extractConciseSubjectTopic(cleanSubject: string): string {
  const withoutBrackets = cleanSubject.replace(/^\[[^\]]+\]\s*/, '').trim();
  const colonIdx = withoutBrackets.indexOf(':');
  const candidate =
    colonIdx >= 3 && colonIdx <= 34
      ? withoutBrackets.slice(0, colonIdx).trim()
      : withoutBrackets;
  const safe = candidate.replace(/["<>\\]/g, '').replace(/\s+/g, ' ').trim();
  if (!safe) return '';
  if (safe.length <= 32) return safe;

  const words = safe.split(' ');
  let acc = '';
  for (const word of words) {
    const next = acc ? `${acc} ${word}` : word;
    if (next.length > 32) break;
    acc = next;
  }
  return acc || safe.slice(0, 32).trim();
}

export function resolveSenderNameForSubject(
  subject: string,
  category: CustomMailCategory = 'custom',
  brandName = 'FairTest',
): string {
  const brand =
    sanitizeHeaderText(brandName, 32)
      .replace(/["<>\\]/g, '')
      .trim() || 'FairTest';
  const cleanSubject = sanitizeHeaderText(subject, 200);
  const lower = cleanSubject.toLowerCase();

  if (/\b(test delivery|smtp|mail server test|test email|connection check)\b/.test(lower)) {
    return `${brand} System Diagnostics`;
  }
  if (/\b(retake|re-exam|reattempt|second attempt|retry exam)\b/.test(lower)) {
    return `${brand} Retake Approvals`;
  }
  if (
    /\b(proctor|proctoring|integrity|cheat|violation|suspicious|telemetry|flag|flagged|webcam|face check)\b/.test(
      lower,
    )
  ) {
    return `${brand} Integrity & Proctoring`;
  }
  if (/\b(result|results|grade|grades|graded|score|scores|marks|transcript|feedback)\b/.test(lower)) {
    return `${brand} Exam Results`;
  }
  if (
    /\b(exam|quiz|midterm|final|assessment|test window|scheduled|invite|invitation|join code|access code|class id)\b/.test(
      lower,
    )
  ) {
    return `${brand} Exam Invitations`;
  }
  if (
    /\b(password|reset|verify|verification|confirm email|otp|account|login|session|biometric|face registration|signup)\b/.test(
      lower,
    )
  ) {
    return `${brand} Account & Security`;
  }
  if (/\b(class|cohort|enroll|enrol|roster|course|syllabus)\b/.test(lower)) {
    return `${brand} Class Coordinator`;
  }
  if (/\b(maintenance|outage|downtime|policy|server|system status|privacy)\b/.test(lower)) {
    return `${brand} System Operations`;
  }

  if (category !== 'custom') {
    return `${brand} ${CATEGORY_SENDER_LABELS[category]}`;
  }

  const topic = extractConciseSubjectTopic(cleanSubject);
  if (topic) {
    return sanitizeHeaderText(`${brand} · ${topic}`, 80);
  }
  return `${brand} Notifications`;
}

export function formatSmtpFromHeader(senderName: string, fromEmail: string): string {
  const cleanName =
    sanitizeHeaderText(senderName, 80)
      .replace(/["<>\\]/g, '')
      .trim() || 'FairTest';
  const cleanEmail = normalizeEmailAddress(fromEmail);
  return `"${cleanName}" <${cleanEmail}>`;
}

export function getMailCategoryLabel(category: CustomMailCategory): string {
  const match = CUSTOM_MAIL_CATEGORIES.find((c) => c.category === category);
  return match ? match.label : 'Custom Message';
}

export function buildFormattedCustomEmail(params: {
  subject: string;
  message: string;
  category: CustomMailCategory;
  priority?: MailPriority;
  senderName?: string;
  senderRole?: string;
  actionLabel?: string;
  actionUrl?: string | null;
}): {
  subject: string;
  text: string;
  html: string;
} {
  const cleanSubject = sanitizeHeaderText(params.subject, 200) || 'FairTest Notification';
  const cleanMessage = String(params.message || '').trim().slice(0, 15000);
  const priority: MailPriority = params.priority === 'high' ? 'high' : 'normal';
  const senderName = sanitizeHeaderText(params.senderName || 'FairTest Administration', 100);
  const senderRole = sanitizeHeaderText(params.senderRole || '', 40);
  const categoryLabel = getMailCategoryLabel(params.category);
  const safeUrl = sanitizeSafeHttpUrl(params.actionUrl);
  const actionLabel = sanitizeHeaderText(params.actionLabel || 'Open FairTest', 60);

  const textParts = [
    priority === 'high' ? `[IMPORTANT] ${cleanSubject}` : cleanSubject,
    `Category: ${categoryLabel}`,
    '',
    cleanMessage,
  ];
  if (safeUrl) {
    textParts.push('', `${actionLabel}: ${safeUrl}`);
  }
  textParts.push(
    '',
    '---',
    `Sent by ${senderName}${senderRole ? ` (${senderRole})` : ''} via FairTest`,
  );

  const paragraphsHtml = cleanMessage
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map(
      (block) =>
        `<p style="margin:0 0 14px 0;color:#334155;font-size:14px;line-height:1.6;">${escapeMailHtml(block).replace(/\n/g, '<br />')}</p>`,
    )
    .join('');

  const badgeBg = priority === 'high' ? '#fef2f2' : '#eff6ff';
  const badgeColor = priority === 'high' ? '#b91c1c' : '#1d4ed8';
  const badgeBorder = priority === 'high' ? '#fecaca' : '#bfdbfe';
  const badgeText = priority === 'high' ? `Important · ${categoryLabel}` : categoryLabel;

  const ctaBlock = safeUrl
    ? `<div style="margin:24px 0 8px 0;">
        <a href="${escapeMailHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;background-color:#1d4ed8;color:#ffffff;text-decoration:none;font-weight:600;font-size:13px;padding:11px 20px;border-radius:8px;">
          ${escapeMailHtml(actionLabel)}
        </a>
      </div>`
    : '';

  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <title>${escapeMailHtml(cleanSubject)}</title>
  </head>
  <body style="margin:0;padding:24px 12px;background-color:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;margin:0 auto;background-color:#ffffff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">
      <tr>
        <td style="padding:20px 24px;border-bottom:1px solid #e2e8f0;background-color:#ffffff;">
          <div style="font-size:16px;font-weight:700;color:#0f172a;letter-spacing:-0.01em;">FairTest</div>
          <div style="font-size:12px;color:#64748b;margin-top:2px;">Virtual Exam &amp; Integrity Portal</div>
        </td>
      </tr>
      <tr>
        <td style="padding:24px;">
          <div style="display:inline-block;padding:4px 10px;border-radius:999px;font-size:11px;font-weight:600;background-color:${badgeBg};color:${badgeColor};border:1px solid ${badgeBorder};margin-bottom:14px;">
            ${escapeMailHtml(badgeText)}
          </div>
          <h1 style="margin:0 0 16px 0;font-size:20px;line-height:1.3;font-weight:700;color:#0f172a;">
            ${escapeMailHtml(cleanSubject)}
          </h1>
          ${paragraphsHtml}
          ${ctaBlock}
        </td>
      </tr>
      <tr>
        <td style="padding:16px 24px;border-top:1px solid #e2e8f0;background-color:#f8fafc;font-size:12px;color:#64748b;line-height:1.5;">
          Sent by <strong style="color:#334155;">${escapeMailHtml(senderName)}</strong>${senderRole ? ` (${escapeMailHtml(senderRole)})` : ''} via FairTest Mail Server.
        </td>
      </tr>
    </table>
  </body>
</html>`;

  return {
    subject: cleanSubject,
    text: textParts.join('\n'),
    html,
  };
}
