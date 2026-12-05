import { useState } from 'react';
import type { ReactNode } from 'react';
import {
  DEFAULT_LIMITS,
  PRIORITY_STEPS,
  RATE_STEPS,
  limitsSummary,
  type TransferLimits,
} from '../lib/jobLimits';

/// Панель лимитов передачи (TC 2.8): выбор из готовых шагов, не поле с числом.
///
/// Единицы у утилит расходятся: `rsync --bwlimit` берёт КиБ/с, `scp -l` —
/// килобиты, `robocopy /IPG:` — миллисекунды паузы между файлами, а `renice` на
/// macOS читает `-n` как надбавку к уже стоящему nice. Поле ввода заставило бы
/// пользователя угадывать единицы, поэтому фронтенд отдаёт только КиБ/с и уровень,
/// а пересчёт делает `limits.rs`.
export function LimitsPanel({
  initial,
  onApply,
  onClose,
}: {
  initial: TransferLimits;
  onApply: (limits: TransferLimits) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<TransferLimits>(initial);

  return (
    <div className="space-y-3 text-[12px] text-slate-200">
      <p className="text-[11px] text-slate-400">
        Настройка действует на новые задачи: шаги уже стоящей в очереди передачи держат то,
        что им обещано при постановке, — лимит не меняется на лету.
      </p>

      <Group
        label="Скорость"
        hint="Единица шагов — кибибайт (1024 байта), как у rsync. Ограничитель ставится там, где он есть у самой утилиты: у rsync и scp. Для cp, tar и сетевой копировки через tar скорость не режется — задача пишет об этом в журнал. У Robocopy родного лимита нет, вместо него пауза между файлами, поэтому точность грубее и один большой файл не затормозится вовсе."
      >
        {RATE_STEPS.map((step) => (
          <Chip
            key={String(step.value)}
            active={draft.kibPerSec === step.value}
            onClick={() => setDraft({ ...draft, kibPerSec: step.value })}
          >
            {step.label}
          </Chip>
        ))}
      </Group>

      <Group
        label="Приоритет процессов"
        hint="Понижается приоритет процесса шага: на Unix — значение nice, его наследуют и дети, в Windows — класс приоритета процесса. Обычный приоритет не трогается, поднять его нельзя без прав суперпользователя."
      >
        {PRIORITY_STEPS.map((step) => (
          <Chip
            key={String(step.value)}
            active={draft.priority === step.value}
            onClick={() => setDraft({ ...draft, priority: step.value })}
          >
            {step.label}
          </Chip>
        ))}
      </Group>

      <p className="text-[11px] text-slate-400" data-limits-summary={limitsSummary(draft)}>
        Передача: <span className="text-slate-200">{limitsSummary(draft)}</span>
      </p>

      <div className="flex justify-end gap-2 pt-1">
        <button
          type="button"
          onClick={() => setDraft(DEFAULT_LIMITS)}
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
          onClick={() => {
            onApply(draft);
            onClose();
          }}
          className="rounded-md bg-blue-500/85 px-3 py-1 text-[11px] font-medium text-white transition-colors hover:bg-blue-500"
        >
          Применить
        </button>
      </div>
    </div>
  );
}

function Group({ label, hint, children }: { label: string; hint: string; children: ReactNode }) {
  return (
    <div className="space-y-1">
      <div className="text-[11px] font-medium text-slate-300">{label}</div>
      <div className="flex flex-wrap gap-1">{children}</div>
      <p className="text-[10px] leading-4 text-slate-500">{hint}</p>
    </div>
  );
}

function Chip({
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
      aria-pressed={active}
      onClick={onClick}
      className={`rounded-md border px-2 py-1 text-[11px] transition-colors ${
        active
          ? 'border-blue-400/50 bg-blue-500/20 text-blue-100'
          : 'border-white/10 text-slate-400 hover:bg-white/5 hover:text-slate-200'
      }`}
    >
      {children}
    </button>
  );
}
