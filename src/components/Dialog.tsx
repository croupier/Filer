import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import type { Conflict, FileEntry, SyncPlan } from '../types';
import type { RenamePlatform, RenameRow, RenameRule } from '../lib/multiRename';
import type { RenameTemplate } from '../lib/renameTemplates';
import { MultiRenamePanel } from './MultiRenameDialog';
import { ConflictPanel, type ConflictDecision } from './ConflictDialog';
import { SearchPanel } from './SearchDialog';
import { SpacePanel } from './SpaceDialog';
import { ChecksumPanel } from './ChecksumDialog';
import { ChecksumBuildPanel } from './ChecksumBuildDialog';
import type { SpaceState } from '../lib/occupiedSpace';
import type { BuildState, VerifyState } from '../lib/checksums';
import { SettingsPanel, type SettingsPage } from './SettingsDialog';
import type { TransferLimits } from '../lib/jobLimits';
import type { AppSettings } from '../lib/settings';
import type { SearchRequest } from '../lib/files';
import type { SearchDraft } from '../lib/searchFilter';
import type { SearchPreset } from '../lib/searchPresets';
import { formatBytes } from '../lib/format';

export type DialogRequest =
  | {
      kind: 'prompt';
      title: string;
      label: string;
      initial: string;
      submitLabel: string;
      closeOnSubmit?: boolean;
      onSubmit: (value: string) => void | Promise<void>;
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
      actions: { label: string; danger?: boolean; closeOnAction?: boolean; onSubmit: () => void }[];
    }
  | {
      /** Только чтение: сведения об объекте, ничего не меняем. */
      kind: 'info';
      title: string;
      rows: { label: string; value: string }[];
    }
  | {
      /** План синхронизации: dry-run уже выполнен, показываем последствия до применения. */
      kind: 'plan';
      title: string;
      source: string;
      destination: string;
      engine: string;
      plan: SyncPlan;
      checksum: boolean;
      actions: { label: string; danger?: boolean; closeOnAction?: boolean; onSubmit: () => void }[];
    }
  | {
      /** Групповое переименование (TC 2.1): панель правит правило и план на лету. */
      kind: 'rename_many';
      title: string;
      entries: FileEntry[];
      platform: RenamePlatform | 'unknown';
      /// Список оживает на каждое открытие: сам объект запроса создаётся один раз
      /// и после сохранения шаблона был бы устаревшим.
      templates: () => RenameTemplate[];
      onSaveTemplate: (name: string, rule: RenameRule) => void;
      onDeleteTemplate: (id: string) => void;
      onApply: (rows: RenameRow[]) => void;
    }
  | {
      /** Диалог конфликта TC-класса (TC 2.2): решение по каждому занятому имени. */
      kind: 'conflict';
      title: string;
      destination: string;
      conflicts: Conflict[];
      onApply: (decisions: ConflictDecision[]) => void;
    }
  | {
      /** Расширенный поиск (TC 2.5): условия собирает диалог, обход запускает панель.
       * `presets` — getter, а не список: панель открыта, приложение сохраняет
       * профиль, и чип обязан появиться без повторного открытия диалога. */
      kind: 'search';
      title: string;
      draft: SearchDraft;
      candidates: { label: string; path: string }[];
      presets: () => SearchPreset[];
      onSavePreset: (name: string, draft: SearchDraft) => void;
      onDeletePreset: (id: string, name: string) => void;
      onSubmit: (request: SearchRequest) => void;
    }
  | {
      /** Настройки (TC 3.5, шаг 1, и TC 3.6): правка, набор колонок, лимиты.
       * `cmdHistory` — живой список сеанса: страница «Команды» показывает его
       * число и включает сохранение именно им, иначе галочка стирала бы набранное. */
      kind: 'settings';
      title: string;
      settings: AppSettings;
      limits: TransferLimits;
      cmdHistory: readonly string[];
      initialPage?: SettingsPage;
      onApplySettings: (settings: AppSettings) => void;
      onApplyLimits: (limits: TransferLimits) => void;
    }
  | {
      /** Подсчёт занятого места (TC 1.11, `Ctrl+L`): состояние живёт в приложении,
       * потому что поток строк и промис команды переживают перерисовку диалога, а
       * закрытие обязано снять обход. */
      kind: 'space';
      title: string;
      state: SpaceState;
      onCancel: () => void;
    }
  | {
      /** Сверка сумм по спискам (TC 1.12): состояние живёт в приложении по той же
       * причине, что у подсчёта места — поток строк и промис команды переживают
       * перерисовку, а закрытие обязано снять чтение диска. */
      kind: 'verify';
      title: string;
      state: VerifyState;
      onCancel: () => void;
    }
  | {
      /** Создание списка сумм (TC 1.12): расчёт идёт потоком, а итог обязан назвать
       * записанный файл — «посчитано» и «записано» для пользователя разные результаты. */
      kind: 'checksum_build';
      title: string;
      state: BuildState;
      onCancel: () => void;
    };

const ACTION_LABELS: Record<SyncPlan['entries'][number]['action'], { label: string; tone: string }> =
  {
    add: { label: 'новый', tone: 'text-emerald-300' },
    update: { label: 'изменится', tone: 'text-sky-300' },
    delete: { label: 'удалится', tone: 'text-red-300' },
    extra: { label: 'лишний', tone: 'text-slate-500' },
  };

/// Название движка для пользователя: он должен видеть, чем именно считаются
/// изменения, потому что от этого зависит наличие дельты и удалений.
function engineLabel(engine: string) {
  if (engine === 'robocopy') return 'Robocopy (Windows)';
  if (engine === 'tar_pipe') return 'tar + ssh';
  return 'rsync';
}

export function Dialog({ request, onClose }: { request: DialogRequest; onClose: () => void }) {
  const [value, setValue] = useState(request.kind === 'prompt' ? request.initial : '');
  const [submitting, setSubmitting] = useState(false);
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

  // Escape закрывает любой диалог, а не только поле ввода: «Переместить в корзину?»
  // и выбор в диалоге конфликта иначе отпускаются только кнопкой («находка» живого
  // прогона интерфейса #210). Глобальный слушатель App при открытом диалоге выходит
  // сразу, так что клавиша до панели всё равно не доходит и действие не выполняет.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const submit = async () => {
    if (request.kind === 'prompt') {
      const trimmed = value.trim();
      if (!trimmed || submitting) return;
      setSubmitting(true);
      try {
        await request.onSubmit(trimmed);
        if (request.closeOnSubmit !== false) onClose();
      } finally {
        setSubmitting(false);
      }
    } else if (request.kind === 'confirm') {
      request.onSubmit();
      onClose();
    }
  };

  /// Панели со своими кнопками: «Отмена» и действие рисует сама панель, общий ряд
  /// внизу только дублировал бы их.
  const panelOwnsActions =
    request.kind === 'rename_many' ||
    request.kind === 'conflict' ||
    request.kind === 'search' ||
    request.kind === 'space' ||
    request.kind === 'verify' ||
    request.kind === 'checksum_build' ||
    request.kind === 'settings';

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
        className={`menu-popover ${
          panelOwnsActions ? 'w-[620px]' : 'w-[440px]'
        } rounded-lg border border-white/10 bg-[#151b24] p-4 shadow-2xl`}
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

        {request.kind === 'rename_many' ? (
          <MultiRenamePanel
            entries={request.entries}
            platform={request.platform}
            templates={request.templates()}
            onSaveTemplate={request.onSaveTemplate}
            onDeleteTemplate={request.onDeleteTemplate}
            onApply={request.onApply}
            onClose={onClose}
          />
        ) : request.kind === 'conflict' ? (
          <ConflictPanel
            conflicts={request.conflicts}
            destination={request.destination}
            onApply={request.onApply}
            onClose={onClose}
          />
        ) : request.kind === 'search' ? (
          <SearchPanel
            draft={request.draft}
            candidates={request.candidates}
            presets={request.presets()}
            onSavePreset={request.onSavePreset}
            onDeletePreset={request.onDeletePreset}
            onSubmit={(payload) => {
              request.onSubmit(payload);
              onClose();
            }}
            onClose={onClose}
          />
        ) : request.kind === 'space' ? (
          <SpacePanel state={request.state} onCancel={request.onCancel} onClose={onClose} />
        ) : request.kind === 'verify' ? (
          <ChecksumPanel state={request.state} onCancel={request.onCancel} onClose={onClose} />
        ) : request.kind === 'checksum_build' ? (
          <ChecksumBuildPanel state={request.state} onCancel={request.onCancel} onClose={onClose} />
        ) : request.kind === 'settings' ? (
          <SettingsPanel
            initialSettings={request.settings}
            initialLimits={request.limits}
            cmdHistory={request.cmdHistory}
            initialPage={request.initialPage}
            onApplySettings={request.onApplySettings}
            onApplyLimits={request.onApplyLimits}
            onClose={onClose}
          />
        ) : request.kind === 'prompt' ? (
          <label className="block text-[11px] text-slate-400">
            {request.label}
            <input
              ref={inputRef}
              value={value}
              disabled={submitting}
              onChange={(event) => setValue(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  void submit();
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
        ) : request.kind === 'plan' ? (
          <div className="space-y-2 text-[12px]">
            <div className="grid grid-cols-[110px_minmax(0,1fr)] gap-1">
              <span className="text-slate-500">Источник</span>
              <span className="break-all text-slate-200">{request.source}</span>
              <span className="text-slate-500">Приёмник</span>
              <span className="break-all text-slate-200">{request.destination}</span>
              <span className="text-slate-500">Движок</span>
              <span className="text-slate-300">{engineLabel(request.engine)}</span>
              <span className="text-slate-500">Сравнение</span>
              <span className="text-slate-300">{request.checksum ? 'по содержимому' : 'размер и дата'}</span>
            </div>

            <div className="flex flex-wrap gap-x-4 gap-y-1 rounded-md border border-white/8 bg-[#0e1219] px-2 py-1.5">
              <span className="text-slate-300">новых: {request.plan.added}</span>
              <span className="text-slate-300">обновляется: {request.plan.updated}</span>
              {request.plan.deleted > 0 && (
                <span className="text-red-300">удалится: {request.plan.deleted}</span>
              )}
              {request.plan.extra > 0 && (
                <span className="text-slate-500">лишних: {request.plan.extra}</span>
              )}
              <span className="ml-auto text-slate-400">{formatBytes(request.plan.bytes)}</span>
            </div>

            {request.plan.entries.length > 0 && (
              <div className="max-h-40 overflow-y-auto rounded-md border border-white/8 bg-[#0e1219] p-1">
                {request.plan.entries.map((entry) => (
                  <div key={`${entry.action}:${entry.path}`} className="flex gap-2 px-1 py-0.5">
                    <span className={`w-16 shrink-0 ${ACTION_LABELS[entry.action].tone}`}>
                      {ACTION_LABELS[entry.action].label}
                    </span>
                    <span className="truncate text-slate-300">{entry.path}</span>
                    <span className="ml-auto shrink-0 text-slate-500">
                      {entry.isDir ? '' : formatBytes(entry.size)}
                    </span>
                  </div>
                ))}
                {request.plan.truncated && (
                  <div className="px-1 py-0.5 text-slate-500">…и дальше по списку</div>
                )}
              </div>
            )}

            {request.plan.warnings.length > 0 && (
              <div className="space-y-0.5 text-[11px] text-amber-300">
                {request.plan.warnings.slice(0, 4).map((warning) => (
                  <div key={warning}>{warning}</div>
                ))}
              </div>
            )}

            {request.plan.truncated && (
              <p className="text-amber-300">План усечён: счётчики неполные, применение заблокировано.</p>
            )}
            {!request.plan.canApply && (
              <p className="text-amber-300">План неполный: применение заблокировано.</p>
            )}
            {request.plan.canApply && request.plan.entries.length === 0 && request.plan.deleted === 0 && (
              <p className="text-slate-400">Различий нет: каталоги уже синхронизированы.</p>
            )}
          </div>
        ) : (
          <p className="text-[12px] leading-5 text-slate-300">{request.message}</p>
        )}

        <div className="mt-4 flex flex-wrap justify-end gap-2">
          {!panelOwnsActions && request.kind !== 'info' && (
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
          {request.kind === 'choice' || request.kind === 'plan'
            ? request.actions.map((action) => (
                <button
                  key={action.label}
                  type="button"
                  onClick={() => {
                    action.onSubmit();
                    if (action.closeOnAction !== false) onClose();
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
            : panelOwnsActions || request.kind === 'info'
              ? null
              : (
                <button
                  type="button"
                  onClick={submit}
                  disabled={submitting}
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
