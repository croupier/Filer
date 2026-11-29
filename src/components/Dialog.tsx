import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';

export type DialogRequest =
  | {
      kind: 'prompt';
      title: string;
      label: string;
      initial: string;
      submitLabel: string;
      onSubmit: (value: string) => void;
    }
  | {
      kind: 'confirm';
      title: string;
      message: string;
      submitLabel: string;
      danger?: boolean;
      onSubmit: () => void;
    }
  | {
      /** Выбор варианта, после которого диалог закрыт: «перезаписать / пропустить». */
      kind: 'choice';
      title: string;
      message: string;
      actions: { label: string; danger?: boolean; onSubmit: () => void }[];
    }
  | {
      /** Только чтение: сведения об объекте, ничего не меняем. */
      kind: 'info';
      title: string;
      rows: { label: string; value: string }[];
    };

export function Dialog({ request, onClose }: { request: DialogRequest; onClose: () => void }) {
  const [value, setValue] = useState(request.kind === 'prompt' ? request.initial : '');
  const inputRef = useRef<HTMLInputElement>(null);
  const titleId = useRef(`dialog-${Math.random().toString(36).slice(2)}`);

  useEffect(() => {
    if (request.kind === 'prompt') {
      const input = inputRef.current;
      input?.focus();
      // Имя файла в диалоге правится целиком, но курсор удобнее в конце.
      input?.setSelectionRange(input.value.length, input.value.length);
    }
  }, [request]);

  const submit = () => {
    if (request.kind === 'prompt') {
      const trimmed = value.trim();
      if (!trimmed) return;
      request.onSubmit(trimmed);
    } else if (request.kind === 'confirm') {
      request.onSubmit();
    }
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/55 pt-32"
      onMouseDown={onClose}
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId.current}
        className="menu-popover w-[440px] rounded-lg border border-white/10 bg-[#151b24] p-4 shadow-2xl"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="mb-3 flex items-center gap-2">
          {request.kind === 'confirm' && request.danger ? (
            <AlertTriangle size={15} className="text-amber-400" />
          ) : (
            <span className="h-[15px] w-[15px]" />
          )}
          <h2 id={titleId.current} className="text-[13px] font-semibold text-slate-100">
            {request.title}
          </h2>
          <button
            type="button"
            aria-label="Закрыть диалог"
            onClick={onClose}
            className="ml-auto text-slate-500 transition-colors hover:text-slate-200"
          >
            <X size={15} />
          </button>
        </div>

        {request.kind === 'prompt' ? (
          <label className="block text-[11px] text-slate-400">
            {request.label}
            <input
              ref={inputRef}
              value={value}
              onChange={(event) => setValue(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  submit();
                } else if (event.key === 'Escape') {
                  event.preventDefault();
                  onClose();
                }
              }}
              className="mt-1 w-full rounded-md border border-white/10 bg-[#0e1219] px-2 py-1.5 text-[12px] text-slate-100 outline-none focus:border-blue-400/50"
            />
          </label>
        ) : request.kind === 'info' ? (
          <div className="space-y-1 text-[12px]">
            {request.rows.map((row) => (
              <div key={row.label} className="grid grid-cols-[110px_minmax(0,1fr)] gap-2">
                <span className="text-slate-500">{row.label}</span>
                <span className="break-all text-slate-200">{row.value}</span>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-[12px] leading-5 text-slate-300">{request.message}</p>
        )}

        <div className="mt-4 flex justify-end gap-2">
          {request.kind !== 'info' && (
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-white/10 px-3 py-1 text-[11px] text-slate-400 transition-colors hover:bg-white/5 hover:text-slate-200"
            >
              Отмена
            </button>
          )}
          {request.kind === 'info' && (
            <button
              type="button"
              autoFocus
              onClick={onClose}
              className="rounded-md bg-blue-500/85 px-3 py-1 text-[11px] font-medium text-white transition-colors hover:bg-blue-500"
            >
              Закрыть
            </button>
          )}
          {request.kind === 'choice'
            ? request.actions.map((action) => (
                <button
                  key={action.label}
                  type="button"
                  onClick={() => {
                    action.onSubmit();
                    onClose();
                  }}
                  className={`rounded-md px-3 py-1 text-[11px] font-medium transition-colors ${
                    action.danger
                      ? 'bg-red-500/85 text-white hover:bg-red-500'
                      : 'bg-blue-500/85 text-white hover:bg-blue-500'
                  }`}
                >
                  {action.label}
                </button>
              ))
            : request.kind === 'info'
              ? null
              : (
                <button
                  type="button"
                  onClick={submit}
                  autoFocus={request.kind === 'confirm'}
                  className={`rounded-md px-3 py-1 text-[11px] font-medium transition-colors ${
                    request.kind === 'confirm' && request.danger
                      ? 'bg-red-500/85 text-white hover:bg-red-500'
                      : 'bg-blue-500/85 text-white hover:bg-blue-500'
                  }`}
                >
                  {request.submitLabel}
                </button>
              )}
        </div>
      </div>
    </div>
  );
}
