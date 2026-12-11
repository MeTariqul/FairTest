import {AlertTriangle, X} from 'lucide-react';
import {useEffect, useId, useState, type FormEvent} from 'react';
import {isDestructiveConfirmationReady} from '../../utils/examLogic';

export interface ConfirmActionDialogProps {
  open: boolean;
  title: string;
  itemLabel: string;
  itemMeta?: string;
  description: string;
  ackLabel?: string;
  requiredPhrase?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'danger' | 'warning';
  busy?: boolean;
  error?: string | null;
  onCancel: () => void;
  onConfirm: () => Promise<void> | void;
}

export function ConfirmActionDialog({
  open,
  title,
  itemLabel,
  itemMeta,
  description,
  ackLabel,
  requiredPhrase,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  tone = 'danger',
  busy = false,
  error = null,
  onCancel,
  onConfirm,
}: ConfirmActionDialogProps) {
  const [typedValue, setTypedValue] = useState('');
  const [acknowledged, setAcknowledged] = useState(false);

  const headingId = useId();
  const descId = useId();
  const inputId = useId();
  const ackId = useId();

  useEffect(() => {
    if (open) {
      setTypedValue('');
      setAcknowledged(false);
    }
  }, [open, title, itemLabel]);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape' && !busy) {
        onCancel();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, busy, onCancel]);

  if (!open) return null;

  const ready = isDestructiveConfirmationReady({
    requiredPhrase,
    typedValue,
    requireAck: Boolean(ackLabel),
    acknowledged,
    busy,
  });

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!ready) return;
    await onConfirm();
  }

  const isWarning = tone === 'warning';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/45 backdrop-blur-[1px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) {
          onCancel();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        aria-describedby={descId}
        data-testid="confirm-action-dialog"
        className="w-full max-w-md max-h-[90dvh] overflow-y-auto bg-white border border-slate-200 rounded-xl shadow-lg"
      >
        <div className="px-5 py-4 border-b border-slate-200 flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className={`h-8 w-8 rounded-lg flex items-center justify-center shrink-0 border ${
                isWarning
                  ? 'bg-amber-50 border-amber-200 text-amber-700'
                  : 'bg-red-50 border-red-200 text-red-700'
              }`}
              aria-hidden="true"
            >
              <AlertTriangle className="h-4 w-4" />
            </div>
            <h2 id={headingId} className="font-display text-base font-semibold text-slate-900 truncate">
              {title}
            </h2>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            aria-label="Close confirmation dialog"
            className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center p-1.5 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-100 disabled:opacity-40"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 space-y-0.5">
            <p className="text-sm font-semibold text-slate-900 break-words">{itemLabel}</p>
            {itemMeta && (
              <p className="text-xs font-mono text-slate-500 break-words">{itemMeta}</p>
            )}
          </div>

          <p id={descId} className="text-xs text-slate-600 leading-relaxed">
            {description}
          </p>

          {ackLabel && (
            <label
              htmlFor={ackId}
              className="flex items-start gap-2.5 rounded-lg border border-slate-200 px-3.5 py-2.5 text-xs text-slate-700 cursor-pointer hover:bg-slate-50"
            >
              <input
                id={ackId}
                type="checkbox"
                data-testid="confirm-action-checkbox"
                checked={acknowledged}
                disabled={busy}
                onChange={(e) => setAcknowledged(e.target.checked)}
                className="mt-0.5 h-3.5 w-3.5 rounded border-slate-300 text-slate-900 focus:ring-blue-700"
              />
              <span className="leading-snug select-none">{ackLabel}</span>
            </label>
          )}

          {requiredPhrase && (
            <div className="space-y-1.5">
              <label htmlFor={inputId} className="block text-xs font-medium text-slate-700">
                Type{' '}
                <code className="font-mono font-semibold text-slate-900 bg-slate-100 border border-slate-200 px-1.5 py-0.5 rounded">
                  {requiredPhrase}
                </code>{' '}
                to enable this action
              </label>
              <input
                id={inputId}
                type="text"
                autoComplete="off"
                spellCheck={false}
                data-testid="confirm-action-input"
                value={typedValue}
                disabled={busy}
                onChange={(e) => setTypedValue(e.target.value)}
                placeholder={requiredPhrase}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono uppercase tracking-wider text-slate-900 focus:border-slate-900 focus:outline-none"
              />
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800"
            >
              {error}
            </div>
          )}

          <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2.5 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={onCancel}
              disabled={busy}
              className="w-full sm:w-auto min-h-[42px] sm:min-h-0 px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-50"
            >
              {cancelLabel}
            </button>
            <button
              type="submit"
              disabled={!ready}
              data-testid="confirm-action-submit"
              className={`w-full sm:w-auto min-h-[42px] sm:min-h-0 px-4 py-2 text-xs font-semibold text-white rounded-lg disabled:opacity-40 disabled:cursor-not-allowed transition-colors ${
                isWarning
                  ? 'bg-amber-700 hover:bg-amber-800'
                  : 'bg-red-700 hover:bg-red-800'
              }`}
            >
              {busy ? 'Processing...' : confirmLabel}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
