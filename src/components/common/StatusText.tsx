import {AlertTriangle, CheckCircle2, Clock, ShieldAlert, XCircle} from 'lucide-react';
import type {AttemptStatus, RiskLevel} from '../../types/index';
import {formatAttemptStatus} from '../../utils/examLogic';

export function RiskIndicator({level, score}: {level: RiskLevel; score?: number}) {
  const scoreText = score !== undefined ? ` (${score})` : '';
  if (level === 'high') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-700 tabular-nums">
        <ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>High Risk{scoreText}</span>
      </span>
    );
  }
  if (level === 'medium') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700 tabular-nums">
        <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>Medium Risk{scoreText}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 tabular-nums">
      <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>Low Risk{scoreText}</span>
    </span>
  );
}

export function AttemptStatusLabel({status}: {status: AttemptStatus}) {
  if (status === 'auto_submitted') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-700">
        <XCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>{formatAttemptStatus(status)}</span>
      </span>
    );
  }
  if (status === 'time_expired') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700">
        <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>{formatAttemptStatus(status)}</span>
      </span>
    );
  }
  if (status === 'in_progress') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-700">
        <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>{formatAttemptStatus(status)}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
      <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>{formatAttemptStatus(status)}</span>
    </span>
  );
}
