import { useState } from 'react';
import type { ReactNode } from 'react';
import { LimitsPanel } from './LimitsDialog';
import { DEFAULT_SETTINGS, PANEL_SIDES, parseSettings, setCmdHistoryPersistence, setTabLockMark, setTabLockReturn, settingsSummary, type AppSettings, type PanelSide } from '../lib/settings';
import {
  COLUMN_CHOICES,
  COLUMN_LIBRARY,
  COLUMN_SETS,
  DEFAULT_COLUMN_SET,
  LOCKED_COLUMN,
  moveColumn,
  type ColumnKey,
} from '../lib/columns';
import type { TransferLimits } from '../lib/jobLimits';
import { SSH_PATTERNS } from '../lib/sshClient';

export type SettingsPage = 'editor' | 'columns' | 'commands' | 'tabs' | 'transfer';

/// Заголовки групп состава колонок и форма названия панели в доступном имени
/// чекбокса: две группы дают одинаковые подписи колонок, поэтому без панели в
/// имени `getByRole` нашёл бы два элемента вместо одного.
const PANEL_TITLES: Record<PanelSide, string> = { left: 'Левая панель', right: 'Правая панель' };
const PANEL_DATIVE: Record<PanelSide, string> = { left: 'левой панели', right: 'правой панели' };

/// Страниц ровно столько, сколько реализовано. Заглушки «скоро» показывать нельзя:
/// они обещают поведение, которого в приложении нет, а остальные донорские страницы
/// (Layout, Display, Confirmation, Folder tabs) приходят своими шагами 3.5.
const PAGES: { id: SettingsPage; label: string }[] = [
  { id: 'editor', label: 'Правка' },
  { id: 'columns', label: 'Колонки' },
  { id: 'commands', label: 'Команды' },
  { id: 'tabs', label: 'Вкладки' },
  { id: 'transfer', label: 'Передача' },
];

/// Окно настроек (TC 3.5, шаг 1, и TC 3.6, шаг 1): список страниц сверху, одна
/// страница под ним.
///
/// Черновик правки живёт в панели, а не в состоянии приложения: «Отмена» и
/// закрытие окна крестиком не должны трогать живую настройку, а «Применить»
/// обязан отдать ровно то, что пользователь видит в поле и в чекбоксах.
export function SettingsPanel({
  initialSettings,
  initialLimits,
  cmdHistory,
  initialPage,
  onApplySettings,
  onApplyLimits,
  onClose,
}: {
  initialSettings: AppSettings;
  initialLimits: TransferLimits;
  /** Живой список команд сеанса (TC 3.7, #255 (а), шаг 3): страница «Команды»
   *  показывает его число и включает сохранение именно им. Без него галочка
   *  записывала бы на диск то, что было сохранено раньше, а не то, что пользователь
   *  набрал в этом окне. */
  cmdHistory: readonly string[];
  /** Страница при открытии: кнопка шапки приходит с «Правка», пункт меню
   *  «Настроить колонки…» — с «Колонки». Без значения окно остаётся на правке. */
  initialPage?: SettingsPage;
  onApplySettings: (settings: AppSettings) => void;
  onApplyLimits: (limits: TransferLimits) => void;
  onClose: () => void;
}) {
  const [page, setPage] = useState<SettingsPage>(initialPage ?? 'editor');
  const [draft, setDraft] = useState<AppSettings>(initialSettings);

  const apply = () => {
    onApplySettings(parseSettings(draft));
    onClose();
  };

  /// Пока своего набора нет на стороне, чекбоксы показывают штатный подробный
  /// набор: иначе страница стартовала бы с пустого состава, и первое же применение
  /// схлопывало бы список колонок в одну.
  const shownColumns = (side: PanelSide): ColumnKey[] =>
    draft.columns[side] ?? COLUMN_SETS[DEFAULT_COLUMN_SET];

  /// Снятая колонка уходит из порядка, включённая встаёт в конец списка: так же
  /// донор добавляет новую колонку в редакторе — справа от остальных.
  const toggleColumn = (side: PanelSide, key: ColumnKey, checked: boolean) => {
    const order = shownColumns(side);
    const next = checked
      ? (order.includes(key) ? order : [...order, key])
      : order.filter((item) => item !== key || item === LOCKED_COLUMN);
    if (next === order) return;
    setDraft({ ...draft, columns: { ...draft.columns, [side]: next } });
  };

  /// Стрелки порядка (TC 3.6, шаг 5, #252 (в)): сдвиг считается по сохранённому
  /// списку, а не по нарисованному — снятые колонки стоят после набора и в
  /// порядок панели не входят.
  const moveColumnInDraft = (side: PanelSide, key: ColumnKey, delta: number) => {
    const order = shownColumns(side);
    const next = moveColumn(order, key, delta);
    if (next === order) return;
    setDraft({ ...draft, columns: { ...draft.columns, [side]: next } });
  };

  /// Строки страницы: сначала колонки набора в их порядке, затем снятые —
  /// справочником. Отдельного списка «что добавить» нет: галочка на снятой
  /// колонке и есть способ вернуть её в набор.
  const listRows = (side: PanelSide): { key: ColumnKey; orderIndex: number }[] => {
    const order = shownColumns(side);
    const off = COLUMN_CHOICES.filter((choice) => !order.includes(choice));
    return [...order.map((key, orderIndex) => ({ key, orderIndex })), ...off.map((key) => ({ key, orderIndex: -1 }))];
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
          {page === 'commands' ? (
            <>
              <label className="flex items-start gap-2">
                <input
                  type="checkbox"
                  checked={draft.saveCmdHistory}
                  aria-label="Сохранять историю команд между запусками"
                  onChange={(event) =>
                    setDraft(setCmdHistoryPersistence(draft, event.target.checked, cmdHistory))
                  }
                  className="mt-0.5 h-3.5 w-3.5 accent-blue-500"
                />
                <span className="text-[11px] font-medium text-slate-300">
                  Сохранять историю команд между запусками
                </span>
              </label>

              <p className="text-[10px] leading-4 text-slate-500">
                История попадает в файл настроек открытым текстом. В командную строку
                печатают пароли и токены аргументами, поэтому сохранение выключено по
                умолчанию: включайте его только на своём компьютере. Снятие галочки
                стирает сохранённые строки, а не прячет их.
              </p>

              <p
                className="text-[11px] text-slate-400"
                data-cmd-history-count={draft.saveCmdHistory ? draft.cmdHistory.length : cmdHistory.length}
              >
                {draft.saveCmdHistory
                  ? `Сохранённых строк: ${draft.cmdHistory.length}.`
                  : `Строк в этом сеансе: ${cmdHistory.length}. Пока галочка снята, на диск не уходит ничего.`}
              </p>

              {/* WINSCP 1.7: донор держит на странице Integration поле «PuTTY/Terminal client
                  path», где кроме пути программы живут подстановки сеанса
                  (https://winscp.net/eng/docs/ui_pref_integration_app). Список подстановок
                  печатается прямо под полем, потому что знак нельзя угадать по одному названию
                  поля, а неверный знак окно не раскрывает молча. */}
              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-slate-300">
                  Внешний SSH-клиент для удалённой панели
                </span>
                <input
                  value={draft.sshClient}
                  aria-label="Внешний SSH-клиент для удалённой панели"
                  placeholder="штатный клиент площадки"
                  spellCheck={false}
                  onChange={(event) => setDraft({ ...draft, sshClient: event.target.value })}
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

              <p
                className="text-[10px] leading-4 text-slate-500"
                data-ssh-client-patterns={SSH_PATTERNS.map((item) => item.sign).join(' ')}
              >
                Строка запускается без оболочки: первое слово — программа, остальные уходят ей как
                есть. Подстановки: {SSH_PATTERNS.map((item) => `${item.sign} — ${item.meaning}`).join('; ')}.
                Пустое значение оставляет штатный клиент площадки.
              </p>

              <p className="text-[10px] leading-4 text-slate-500">
                Пароль, порт, ключ и имя сеанса строка не получает — приложение не передаёт секрет
                в аргументы процесса, а остального панель не знает. Шаблон без адреса подключения
                отклоняется: сохранённого профиля клиента под именем сеанса у приложения нет.
              </p>
            </>
          ) : page === 'editor' ? (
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
            </>
          ) : page === 'tabs' ? (
            <>
              <label className="flex items-start gap-2">
                <input
                  type="checkbox"
                  checked={draft.showTabLockMark}
                  aria-label="Показывать звёздочку перед заголовком закреплённой вкладки"
                  onChange={(event) => setDraft(setTabLockMark(draft, event.target.checked))}
                  className="mt-0.5 h-3.5 w-3.5 accent-blue-500"
                />
                <span className="text-[11px] font-medium text-slate-300">
                  Показывать звёздочку перед заголовком закреплённой вкладки
                </span>
              </label>

              <p className="text-[10px] leading-4 text-slate-500">
                Знак — только оформление: вкладка остаётся закреплённой и не закрывается,
                даже когда звёздочка скрыта. Закрепление и снятие — в меню вкладки, список
                открывает Ctrl+Shift+A. Донор держит эту опцию на странице Configuration
                Folder tabs, поэтому знак общий для обеих панелей.
              </p>

              <p
                className="text-[11px] text-slate-400"
                data-tab-lock-mark-state={draft.showTabLockMark ? 'shown' : 'hidden'}
              >
                {draft.showTabLockMark ? 'Знак показан у закреплённых вкладок.' : 'Знак скрыт, замок действует.'}
              </p>

              <label className="flex items-start gap-2">
                <input
                  type="checkbox"
                  checked={draft.tabLockReturnOnSwitch}
                  aria-label="Возвращать закреплённую вкладку на сохранённый каталог при смене вкладки"
                  onChange={(event) => setDraft(setTabLockReturn(draft, event.target.checked))}
                  className="mt-0.5 h-3.5 w-3.5 accent-blue-500"
                />
                <span className="text-[11px] font-medium text-slate-300">
                  Возвращать закреплённую вкладку на сохранённый каталог при смене вкладки
                </span>
              </label>

              <p className="text-[10px] leading-4 text-slate-500">
                Опция действует для режима «Закрепить с возвратом каталога»: вход во вкладку
                отдаёт ей сохранённый путь. Снятая, она оставляет возврат ручным — клик по уже
                активной вкладке, кнопка \ в полосе вкладок и Ctrl+\; о чужом пути по-прежнему
                сообщает знак «!» перед именем вкладки.
              </p>

              <p
                className="text-[11px] text-slate-400"
                data-tab-lock-return-state={draft.tabLockReturnOnSwitch ? 'auto' : 'manual'}
              >
                {draft.tabLockReturnOnSwitch
                  ? 'Возврат выполняется при смене вкладки.'
                  : 'Возврат только по клику на активной вкладке, кнопке \\ и Ctrl+\\.'}
              </p>
            </>
          ) : (
            <div className="space-y-2">
              {PANEL_SIDES.map((side) => (
                <div
                  key={side}
                  className="space-y-1"
                  data-columns-panel={side}
                  data-columns-state={draft.columns[side] === null ? 'preset' : 'custom'}
                  data-columns-order={shownColumns(side).join(' ')}
                >
                  <span className="block text-[11px] font-medium text-slate-300">
                    {PANEL_TITLES[side]}
                  </span>
                  {listRows(side).map(({ key, orderIndex }) => {
                    const inSet = orderIndex >= 0;
                    const last = shownColumns(side).length - 1;
                    return (
                      <div
                        key={key}
                        className="flex items-center gap-2 text-[12px] text-slate-200"
                        data-column-row={key}
                        data-column-order={inSet ? orderIndex : undefined}
                      >
                        <label className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={inSet}
                            disabled={key === LOCKED_COLUMN}
                            aria-label={`Колонка ${COLUMN_LIBRARY[key].label} в ${PANEL_DATIVE[side]}`}
                            onChange={(event) => toggleColumn(side, key, event.target.checked)}
                            className="h-3.5 w-3.5 accent-blue-500 disabled:opacity-45"
                          />
                          {COLUMN_LIBRARY[key].label}
                          {key === LOCKED_COLUMN && (
                            <span className="text-[10px] text-slate-500">обязательная</span>
                          )}
                        </label>
                        {inSet && key !== LOCKED_COLUMN && (
                          <span className="flex gap-1">
                            <button
                              type="button"
                              title="Поднять колонку в порядке списка"
                              disabled={orderIndex <= 1}
                              aria-label={`Выше: колонка ${COLUMN_LIBRARY[key].label} в ${PANEL_DATIVE[side]}`}
                              onClick={() => moveColumnInDraft(side, key, -1)}
                              className="rounded border border-white/10 px-1.5 text-[10px] text-slate-400 transition-colors hover:bg-white/5 hover:text-slate-200 disabled:opacity-35 disabled:hover:bg-transparent"
                            >
                              Выше
                            </button>
                            <button
                              type="button"
                              title="Опустить колонку в порядке списка"
                              disabled={orderIndex >= last}
                              aria-label={`Ниже: колонка ${COLUMN_LIBRARY[key].label} в ${PANEL_DATIVE[side]}`}
                              onClick={() => moveColumnInDraft(side, key, 1)}
                              className="rounded border border-white/10 px-1.5 text-[10px] text-slate-400 transition-colors hover:bg-white/5 hover:text-slate-200 disabled:opacity-35 disabled:hover:bg-transparent"
                            >
                              Ниже
                            </button>
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              ))}
              <p className="text-[10px] leading-4 text-slate-500">
                Наборы колонок у панелей свои: снять колонку в левой — не значит снять её в
                правой. Клавиши Ctrl+F1 и Ctrl+F2 переключают активную панель на штатные
                наборы, Shift+F1 переводит её между своим набором и подробным. Ширину
                колонки меняет перетаскивание границы в шапке: значение сохраняется для
                этой панели и переживает смену набора, двойной щелчок по границе
                возвращает штатную ширину. Порядок колонок задают стрелки «Выше» и
                «Ниже»: колонка имени остаётся первой, остальное панель рисует в
                сохранённом порядке, и у панелей порядок свой.
              </p>
            </div>
          )}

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
