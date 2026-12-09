import { useMemo, useState, type ReactNode } from 'react';
import { Plus, Search, Trash2 } from 'lucide-react';
import type { SearchKind, SearchRequest } from '../lib/files';
import {
  SIZE_UNITS,
  contentIsUsable,
  contentSummary,
  describeFilter,
  draftToRequest,
  type SearchDraft,
  type SizeUnitId,
  type TriState,
} from '../lib/searchFilter';
import { presetDraft, type SearchPreset } from '../lib/searchPresets';
import { DATE_PRESETS, dateWindowNote, matchDatePreset } from '../lib/searchDatePresets';
/// Диалог «Расширенный поиск» (строка 2.5 плана TC, `Alt+F7`). Условия считаются
/// в `lib/searchFilter.ts`, здесь только поля: панель обязана показывать те же
/// ограничения, которые уходят в обход, иначе чип результата врут.

const KIND_LABELS: Record<SearchKind, string> = {
  any: 'всё',
  files: 'файлы',
  dirs: 'каталоги',
};

const TRI_LABELS: Record<TriState, string> = { any: 'любой', yes: 'да', no: 'нет' };

const inputClass =
  'w-full rounded-md border border-white/10 bg-[#0e1219] px-2 py-1.5 text-[12px] text-slate-100 outline-none focus:border-blue-400/50';
const smallInputClass =
  'w-full rounded-md border border-white/10 bg-[#0e1219] px-2 py-1 text-[12px] text-slate-100 outline-none focus:border-blue-400/50';

export function SearchPanel({
  draft: initialDraft,
  candidates,
  presets = [],
  onSavePreset,
  onDeletePreset,
  onSubmit,
  onClose,
}: {
  draft: SearchDraft;
  /// Каталог, которые панель предлагает добавить одним нажатием: текущая папка
  /// второй панели и закладки. Полный путь пользователь всегда впишет сам.
  candidates: { label: string; path: string }[];
  /// Сохранённые профили запроса (TC 2.5, страница «Search: Load/Save»). Список
  /// приходит из приложения и перечитывается на каждый рендер: профиль, сохранённый
  /// минуту назад, обязан появиться в списке без повторного открытия диалога.
  presets?: SearchPreset[];
  onSavePreset?: (name: string, draft: SearchDraft) => void;
  onDeletePreset?: (id: string, name: string) => void;
  onSubmit: (request: SearchRequest) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<SearchDraft>(initialDraft);
  const [presetName, setPresetName] = useState('');
  const request = useMemo(() => draftToRequest(draft), [draft]);
  const summary = describeFilter(request.filter);
  /// Образец содержимого обязателен, когда включён поиск по нему: без него обходчик
  /// выложил бы всё дерево, а кнопка «Найти» выглядела бы всемогущей.
  const runIsBlocked = request.roots.length === 0 || (draft.inContent && !contentIsUsable(draft));
  const patch = (changes: Partial<SearchDraft>) => setDraft((current) => ({ ...current, ...changes }));
  /// Загрузка профиля заменяет черновик целиком, копией из `presetDraft`: чип
  /// нажимают несколько раз, и правка поля не должна менять сохранённый профиль.
  const applyPreset = (preset: SearchPreset) => setDraft(presetDraft(preset));
  const trimmedPresetName = presetName.trim();
  const presetNameTaken = presets.some(
    (preset) => preset.name.toLowerCase() === trimmedPresetName.toLowerCase(),
  );
  /// Занятое имя кнопку не глушит: кнопка под отказом выглядела бы сломанной, а
  /// отказ обязан прозвучать строкой журнала, которую пользователь увидит.
  const canSavePreset = Boolean(trimmedPresetName);
  const setRoot = (index: number, value: string) =>
    setDraft((current) => ({
      ...current,
      roots: current.roots.map((root, position) => (position === index ? value : root)),
    }));
  const dropRoot = (index: number) =>
    setDraft((current) => ({ ...current, roots: current.roots.filter((_, position) => position !== index) }));
  const addRoot = (path: string) => {
    const trimmed = path.trim();
    if (!trimmed) return;
    setDraft((current) => {
      const kept = current.roots.filter((root) => root.trim());
      if (kept.includes(trimmed)) return current;
      return { ...current, roots: [...kept, trimmed] };
    });
  };
  /// Пустая строка добавляется без проверки: пользователь впишет путь в ней, а
  /// в обход уходят только заполненные строки.
  const addBlankRoot = () => setDraft((current) => ({ ...current, roots: [...current.roots, ''] }));

  /// Сутки берутся на каждый рендер: окно пресета привязано к календарному дню,
  /// поэтому вчерашний «7 дней» сегодня уже не активен, хотя поля не менялись.
  const dateNow = new Date();
  const dateMatch = matchDatePreset(draft, dateNow);
  return (
    <div className="space-y-3 text-[12px] text-slate-200">
      <div className="flex flex-wrap items-center gap-1 rounded-md border border-white/8 bg-[#0e1219] px-2 py-1.5">
        <span className="text-[11px] text-slate-500">профили запроса:</span>
        {presets.length === 0 && (
          <span data-search-preset-empty className="text-[11px] text-slate-500">
            пока нет — соберите условия и сохраните их под именем
          </span>
        )}
        {presets.map((preset) => (
          <span
            key={preset.id}
            data-search-preset-chip={preset.id}
            className="flex items-center gap-0.5 rounded-md border border-white/10 text-[11px] text-slate-300"
          >
            <button
              type="button"
              data-search-preset={preset.id}
              title={`Загрузить условия профиля «${preset.name}»`}
              onClick={() => applyPreset(preset)}
              className="px-1.5 py-0.5 transition-colors hover:bg-white/5"
            >
              {preset.name}
            </button>
            <button
              type="button"
              data-search-preset-remove={preset.id}
              aria-label={`Удалить профиль ${preset.name}`}
              onClick={() => onDeletePreset?.(preset.id, preset.name)}
              className="px-1 py-0.5 text-slate-500 transition-colors hover:text-red-300"
            >
              <Trash2 size={11} />
            </button>
          </span>
        ))}
        <input
          data-search-preset-name
          value={presetName}
          placeholder="имя нового профиля"
          aria-label="Имя профиля запроса"
          onChange={(event) => setPresetName(event.target.value)}
          className="min-w-32 flex-1 rounded-md border border-white/10 bg-[#0e1219] px-2 py-0.5 text-[11px] text-slate-100 outline-none focus:border-blue-400/50"
        />
        <button
          type="button"
          data-search-preset-save
          disabled={!canSavePreset}
          title={presetNameTaken ? 'Имя занято: профиль под ним не перезаписывается.' : 'Сохранить текущие условия под этим именем'}
          onClick={() => {
            onSavePreset?.(trimmedPresetName, draft);
            setPresetName('');
          }}
          className={`rounded-md border px-2 py-0.5 text-[11px] transition-colors ${
            canSavePreset
              ? 'border-white/10 text-slate-200 hover:bg-white/5'
              : 'cursor-not-allowed border-white/5 text-slate-600'
          }`}
        >
          Сохранить запрос
        </button>
        {presetNameTaken && (
          <span data-search-preset-taken className="w-full text-[11px] text-amber-300">
            имя занято — сохранение откажет, профиль под ним не перезаписывается
          </span>
        )}
      </div>

      <Field
        label="Искать в"
        hint="Каталогов может быть несколько: обход идёт всеми ними за один запрос, а результаты группируются по своей точке старта."
      >
        <div className="space-y-1">
          {draft.roots.length === 0 && (
            <p className="text-[11px] text-amber-300">Ни одного каталога: добавьте хотя бы один.</p>
          )}
          {draft.roots.map((root, index) => (
            <div key={`${index}:${root}`} className="flex items-center gap-1.5">
              <input
                value={root}
                onChange={(event) => setRoot(index, event.target.value)}
                spellCheck={false}
                aria-label={`Каталог поиска ${index + 1}`}
                className={smallInputClass}
              />
              <button
                type="button"
                aria-label={`Убрать каталог ${root}`}
                onClick={() => dropRoot(index)}
                className="shrink-0 rounded p-1 text-slate-500 transition-colors hover:bg-white/8 hover:text-red-300"
              >
                <Trash2 size={13} />
              </button>
            </div>
          ))}
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            <button
              type="button"
              title="Добавить ещё одну строку каталога: путь впишете сами"
              onClick={addBlankRoot}
              className="flex items-center gap-1 rounded-md border border-white/10 px-2 py-1 text-[11px] text-slate-300 transition-colors hover:bg-white/5 hover:text-white"
            >
              <Plus size={12} /> Другой путь
            </button>
            {candidates.map((candidate) => (
              <button
                key={candidate.path}
                type="button"
                title={candidate.path}
                onClick={() => addRoot(candidate.path)}
                className="max-w-[220px] truncate rounded-md border border-white/10 px-2 py-1 text-[11px] text-slate-300 transition-colors hover:bg-white/5 hover:text-white"
              >
                + {candidate.label}
              </button>
            ))}
          </div>
        </div>
      </Field>

      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-3">
        <Field label="Имя (маски)" hint="`* ? [ ]`, `;` — через точку с запятой несколько, `!` в начале — исключить. Пусто = любые имена.">
          <input
            autoFocus
            value={draft.query}
            onChange={(event) => patch({ query: event.target.value })}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !runIsBlocked) {
                event.preventDefault();
                onSubmit(request);
              }
            }}
            spellCheck={false}
            placeholder="*.rs; !target"
            aria-label="Маски имени"
            className={inputClass}
          />
        </Field>
        <Field label="Исключить каталоги" hint="Маски имён папок: исключённый каталог не обходится целиком, а не просто скрывается из списка.">
          <input
            value={draft.excludeDirs}
            onChange={(event) => patch({ excludeDirs: event.target.value })}
            spellCheck={false}
            placeholder="node_modules; .git; target"
            aria-label="Исключаемые каталоги"
            className={inputClass}
          />
        </Field>
      </div>

      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-3">
        <Field label="Тип объекта" hint="Каталоги и файлы ищутся вместе: «только каталоги» оставит в списке папки, обход при этом спускается дальше.">
          <div className="flex gap-1">
            {(Object.keys(KIND_LABELS) as SearchKind[]).map((kind) => (
              <button
                key={kind}
                type="button"
                aria-pressed={draft.kind === kind}
                onClick={() => patch({ kind })}
                className={`flex-1 rounded-md border px-2 py-1 text-[11px] transition-colors ${
                  draft.kind === kind
                    ? 'border-blue-400/50 bg-blue-500/20 text-blue-100'
                    : 'border-white/10 text-slate-400 hover:bg-white/5 hover:text-slate-200'
                }`}
              >
                {KIND_LABELS[kind]}
              </button>
            ))}
          </div>
        </Field>
        <Field label="Размер, от — до" hint="Только для файлов: у каталога размера нет, и он проходит это условие всегда.">
          <div className="flex items-center gap-1.5">
            <input
              value={draft.minSize}
              onChange={(event) => patch({ minSize: event.target.value })}
              inputMode="decimal"
              placeholder="от"
              aria-label="Минимальный размер"
              className={smallInputClass}
            />
            <span className="shrink-0 text-slate-500">—</span>
            <input
              value={draft.maxSize}
              onChange={(event) => patch({ maxSize: event.target.value })}
              inputMode="decimal"
              placeholder="до"
              aria-label="Максимальный размер"
              className={smallInputClass}
            />
            <select
              value={draft.sizeUnit}
              onChange={(event) => patch({ sizeUnit: event.target.value as SizeUnitId })}
              aria-label="Единица размера"
              className="shrink-0 rounded-md border border-white/10 bg-[#0e1219] px-1.5 py-1 text-[11px] text-slate-200 outline-none focus:border-blue-400/50"
            >
              {SIZE_UNITS.map((unit) => (
                <option key={unit.id} value={unit.id}>{unit.label}</option>
              ))}
            </select>
          </div>
        </Field>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[11px] text-slate-500">границы правки:</span>
        {DATE_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            data-search-date-preset={preset.id}
            aria-pressed={dateMatch !== null && dateMatch.preset.id === preset.id}
            title={preset.hint}
            onClick={() => {
              const picked = preset.range(dateNow);
              patch({ modifiedAfter: picked.from, modifiedBefore: picked.to });
            }}
            className={`rounded-md border px-2 py-0.5 text-[11px] transition-colors ${
              dateMatch !== null && dateMatch.preset.id === preset.id
                ? 'border-blue-400/50 bg-blue-500/20 text-blue-100'
                : 'border-white/10 text-slate-400 hover:bg-white/5 hover:text-slate-200'
            }`}
          >
            {preset.label}
          </button>
        ))}
        {dateMatch !== null && (
          <span data-search-date-note className="text-[11px] text-slate-500">
            {dateWindowNote(dateMatch.window)}
          </span>
        )}
      </div>

      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-3">
        <Field label="Изменён не раньше" hint="Граница включается и считается по местному времени: «с 1 января» — весь этот день.">
          <input
            type="date"
            value={draft.modifiedAfter}
            onChange={(event) => patch({ modifiedAfter: event.target.value })}
            aria-label="Дата изменения не раньше"
            className={smallInputClass}
          />
        </Field>
        <Field label="Изменён не позже" hint="Поле «до» включает сутки целиком, иначе последний день диапазона терялся бы в первый час.">
          <input
            type="date"
            value={draft.modifiedBefore}
            onChange={(event) => patch({ modifiedBefore: event.target.value })}
            aria-label="Дата изменения не позже"
            className={smallInputClass}
          />
        </Field>
      </div>

      <Field label="Атрибуты" hint="«Системный» существует только в Windows: на macOS и Linux это условие не находит ничего.">
        <div className="grid grid-cols-3 gap-2">
          <AttributeSelect label="Скрытый" value={draft.hidden} onChange={(hidden) => patch({ hidden })} />
          <AttributeSelect label="Системный" value={draft.system} onChange={(system) => patch({ system })} />
          <AttributeSelect label="Только для чтения" value={draft.readOnly} onChange={(readOnly) => patch({ readOnly })} />
        </div>
      </Field>

      <div className="flex flex-wrap items-center gap-4 text-[11px] text-slate-300">
        <label className="flex items-center gap-1.5">
          <input
            type="checkbox"
            data-search-content
            checked={draft.inContent}
            onChange={(event) => patch({ inContent: event.target.checked })}
            className="accent-blue-500"
          />
          <span title="Читается содержимое файлов обходчиком ОС: маска имени остаётся фильтром файлов, а остальные условия к содержимому не применяются.">
            Искать в содержимом
          </span>
        </label>
        {draft.inContent && (
          <div className="w-full space-y-1.5 rounded-md border border-white/8 bg-[#0e1219]/60 p-2">
            <input
              value={draft.contentPattern}
              onChange={(event) => patch({ contentPattern: event.target.value })}
              spellCheck={false}
              placeholder={draft.contentFixed ? 'буквальный текст' : 'регулярное выражение (ERE)'}
              aria-label="Образец содержимого"
              className={inputClass}
            />
            <div className="flex flex-wrap items-center gap-4 text-[11px] text-slate-300">
              <ContentToggle
                label="как текст"
                hint="Без регулярки: скобки, звёздочки и точки читаются буквально."
                value={draft.contentFixed}
                onChange={(contentFixed) => patch({ contentFixed })}
              />
              <ContentToggle
                label="учитывать регистр"
                hint="По умолчанию регистр не важен — кириллица складывается только в UTF-8-локали, обходчику она задаётся явно."
                value={draft.contentCase}
                onChange={(contentCase) => patch({ contentCase })}
              />
              <ContentToggle
                label="целое слово"
                hint="Совпадением считается слово целиком: «порт» не найдётся в «портов»."
                value={draft.contentWord}
                onChange={(contentWord) => patch({ contentWord })}
              />
            </div>
            <p className="text-[11px] text-slate-500">
              {contentIsUsable(draft)
                ? 'Файлы читаются целиком; на каждое имя показывается не больше трёх совпадений, а список ограничен сверху пятью тысячами строк. Скрытые файлы и папки обходчик читает независимо от галки показ скрытых.'
                : 'Образец пуст: без него обходчик выложил бы всё дерево.'}
            </p>
          </div>
        )}
        <label className="flex items-center gap-1.5">
          <input
            type="checkbox"
            checked={draft.emptyDirsOnly}
            onChange={(event) => patch({ emptyDirsOnly: event.target.checked })}
            className="accent-blue-500"
          />
          <span title="Остальные условия к таким каталогам не применяются: у пустой папки нет ни размера, ни даты, ни атрибутов — только имя.">
            Только пустые каталоги
          </span>
        </label>
        <label className="flex items-center gap-1.5">
          <input
            type="checkbox"
            checked={draft.showHidden}
            onChange={(event) => patch({ showHidden: event.target.checked })}
            className="accent-blue-500"
          />
          <span title="Тот же переключатель «Показывать скрытые», что в настройках вида панели.">
            Искать скрытые объекты
          </span>
        </label>
      </div>

      <p data-search-summary className="text-[11px] text-slate-500">
        {contentSummary(draft, summary)}
      </p>

      <div className="mt-1 flex items-center justify-between gap-2">
        <span className="text-[11px] text-slate-500">
          {`каталогов в обходе: ${request.roots.length}`}
        </span>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-white/10 px-3 py-1 text-[11px] text-slate-400 transition-colors hover:bg-white/5 hover:text-slate-200"
          >
            Отмена
          </button>
          <button
            type="button"
            data-search-run
            disabled={runIsBlocked}
            onClick={() => onSubmit(request)}
            className={`flex items-center gap-1.5 rounded-md px-3 py-1 text-[11px] font-medium transition-colors ${
              runIsBlocked ? 'cursor-not-allowed bg-white/5 text-slate-500' : 'bg-blue-500/85 text-white hover:bg-blue-500'
            }`}
          >
            <Search size={12} /> Найти
          </button>
        </div>
      </div>
    </div>
  );
}

function ContentToggle({
  label,
  hint,
  value,
  onChange,
}: {
  label: string;
  hint: string;
  value: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <label className="flex items-center gap-1.5" title={hint}>
      <input
        type="checkbox"
        checked={value}
        onChange={(event) => onChange(event.target.checked)}
        className="accent-blue-500"
      />
      <span>{label}</span>
    </label>
  );
}

/// Поля условий вынесены в экспорт: окно отметки группы (строка 1.5) держит те
/// же размеры, даты и атрибуты, что и поиск, — донор прямо говорит про него
/// «the same options as the search function!».
export function AttributeSelect({
  label,
  value,
  onChange,
}: {
  label: string;
  value: TriState;
  onChange: (next: TriState) => void;
}) {
  return (
    <label className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
      <span className="truncate">{label}</span>
      <select
        value={value}
        onChange={(event) => onChange(event.target.value as TriState)}
        aria-label={`Атрибут: ${label}`}
        className="shrink-0 rounded-md border border-white/10 bg-[#0e1219] px-1.5 py-1 text-[11px] text-slate-200 outline-none focus:border-blue-400/50"
      >
        {(Object.keys(TRI_LABELS) as TriState[]).map((option) => (
          <option key={option} value={option}>{TRI_LABELS[option]}</option>
        ))}
      </select>
    </label>
  );
}

export function Field({ label, hint, children }: { label: string; hint: string; children: ReactNode }) {
  return (
    <label className="block text-[11px] text-slate-400" title={hint}>
      <span className="mb-1 block">{label}</span>
      {children}
    </label>
  );
}
