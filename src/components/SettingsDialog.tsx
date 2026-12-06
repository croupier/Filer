import { useState } from 'react';
import type { ReactNode } from 'react';
import { LimitsPanel } from './LimitsDialog';
import { DEFAULT_SETTINGS, parseSettings, settingsSummary, type AppSettings } from '../lib/settings';
import type { TransferLimits } from '../lib/jobLimits';

export type SettingsPage = 'editor' | 'transfer';

/// Страниц ровно столько, сколько реализовано. Заглушки «скоро» показывать нельзя:
/// они обещают поведение, которого в приложении нет, а остальные донорские страницы
/// (Layout, Display, Confirmation, Folder tabs) приходят своими шагами 3.5.
const PAGES: { id: SettingsPage; label: string }[] = [
  { id: 'editor', label: 'Правка' },
  { id: 'transfer', label: 'Передача' },
];

/// Окно настроек (TC 3.5, шаг 1): список страниц сверху, одна страница под ним.
///
/// Черновик правки живёт в панели, а не в состоянии приложения: «Отмена» и
/// закрытие окна крестиком не должны трогать живую настройку, а «Применить»
/// обязан отдать ровно то, что пользователь видит в поле.
export function SettingsPanel({
  initialSettings,
  initialLimits,
  onApplySettings,
  onApplyLimits,
  onClose,
}: {
  initialSettings: AppSettings;
  initialLimits: TransferLimits;
  onApplySettings: (settings: AppSettings) => void;
  onApplyLimits: (limits: TransferLimits) => void;
  onClose: () => void;
}) {
  const [page, setPage] = useState<SettingsPage>('editor');
  const [draft, setDraft] = useState<AppSettings>(initialSettings);

  const apply = () => {
    onApplySettings(parseSettings(draft));
    onClose();
  };

  return (
    <div className="space-y-3 text-[12px] text-slate-200" data-settings-page={page}>
      <div className="flex gap-1">
        {PAGES.map((item) => (
          <PageTab key={item.id} active={page === item.id} onClick={() => setPage(item.id)}>
            {item.label}
          </PageTab>
        ))}
      </div>

      {page === 'transfer' ? (
        <LimitsPanel initial={initialLimits} onApply={onApplyLimits} onClose={onClose} />
      ) : (
        <>
          <label className="block space-y-1">
            <span className="text-[11px] font-medium text-slate-300">Своя программа для правки</span>
            <input
              value={draft.editor}
              aria-label="Своя программа для правки"
              placeholder="штатная программа ОС"
              spellCheck={false}
              onChange={(event) => setDraft({ ...draft, editor: event.target.value })}
              onKeyDown={(event) => {
                if (event.key !== 'Enter') return;
                // Enter в поле применяет настройку: с открытым диалогом клавиша
                // до обработчика приложения всё равно не доходит.
                event.preventDefault();
                apply();
              }}
              className="w-full rounded-md border border-white/10 bg-black/25 px-2 py-1 text-[12px] text-slate-100 outline-none focus:border-blue-400/60"
            />
          </label>

          <p className="text-[10px] leading-4 text-slate-500">
            Программа запускается без аргументов: файл передаётся ей единственным параметром. Пустое
            значение оставляет штатную программу площадки — в Windows это Блокнот, в macOS —
            приложение, назначенное для типа файла, в Linux — переменные среды VISUAL и EDITOR, иначе
            назначенная для типа программа. Значение с расширением .app на macOS запускается через
            «open -a», остальные — напрямую.
          </p>

          <p className="text-[11px] text-slate-400" data-settings-summary={settingsSummary(draft)}>
            Настройка: <span className="text-slate-200">{settingsSummary(draft)}</span>
          </p>

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setDraft(DEFAULT_SETTINGS)}
              className="mr-auto rounded-md border border-white/10 px-3 py-1 text-[11px] text-slate-400 transition-colors hover:bg-white/5 hover:text-slate-200"
            >
              Сбросить
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-white/10 px-3 py-1 text-[11px] text-slate-400 transition-colors hover:bg-white/5 hover:text-slate-200"
            >
              Отмена
            </button>
            <button
              type="button"
              autoFocus
              onClick={apply}
              className="rounded-md bg-blue-500/85 px-3 py-1 text-[11px] font-medium text-white transition-colors hover:bg-blue-500"
            >
              Применить
            </button>
          </div>
        </>
      )}
    </div>
  );
}

function PageTab({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-current={active ? 'page' : undefined}
      onClick={onClick}
      className={`rounded-md border px-3 py-1 text-[11px] transition-colors ${
        active
          ? 'border-blue-400/50 bg-blue-500/20 text-blue-100'
          : 'border-white/10 text-slate-400 hover:bg-white/5 hover:text-slate-200'
      }`}
    >
      {children}
    </button>
  );
}
