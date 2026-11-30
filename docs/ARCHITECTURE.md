# Архитектура Filer

## Слои

```text
React UI
  App / MenuBar / Toolbar / FilePanel / BottomDock / TasksPanel / Dialog
        |
        | Tauri invoke + events
        v
Rust commands
  files / remote / sync / jobs
        |
        | Task -> Vec<ExternalCommand>
        v
Platform planner
  Windows / macOS / Linux
        |
        v
Нативные процессы ОС
  PowerShell / Robocopy / coreutils / OpenSSH / rsync / tar
```

UI не копирует файлы сам. Он формирует задачу, показывает подтверждение и план, затем получает снимки состояния из Rust.

## Границы модулей

| Модуль | Ответственность | Ключевые точки |
|---|---|---|
| `src/App.tsx` | Состояние панелей, диалоги, подтверждения, запуск задач, sync flow | `startTask` — `src/App.tsx:184`; `confirmTransfer` — `src/App.tsx:293`; `syncFlow` — `src/App.tsx:851` |
| `src/components/FilePanel.tsx` | Вкладки, listing, поиск, сортировка, выделение, пагинация, виртуализация, session-кэш | `loadDirectory` — `src/components/FilePanel.tsx:231`; keyboard — `src/components/FilePanel.tsx:604`; virtual rows — `src/components/FilePanel.tsx:690` |
| `src/lib/directoryCache.ts` | Чистые операции над кэшем страниц | `directoryViewKey` — `src/lib/directoryCache.ts:18` |
| `src/lib/useJobs.ts` | React-снимок очереди, live-события, управление | `useJobs` — `src/lib/useJobs.ts:27` |
| `src-tauri/src/lib.rs` | Регистрация Tauri-команд и запуск приложения | `run` — `src-tauri/src/lib.rs:21` |
| `src-tauri/src/files.rs` | Локальный listing и preflight copy/move/rename/create | `list_directory` — `src-tauri/src/files.rs:142`; `read_directory_page` — `src-tauri/src/files.rs:224` |
| `src-tauri/src/remote.rs` | SSH listing, preflight и файловые команды | `list_remote_directory` — `src-tauri/src/remote.rs:131`; server script — `src-tauri/src/remote.rs:415` |
| `src-tauri/src/sync.rs` | Выбор движка, dry-run план, apply, copy/move по сети | `build_plan` — `src-tauri/src/sync.rs:599`; `apply_commands` — `src-tauri/src/sync.rs:1006` |
| `src-tauri/src/jobs.rs` | Очередь, процесс, watchdog, пауза, отмена, статистика | `run_task` — `src-tauri/src/jobs.rs:331`; `worker_loop` — `src-tauri/src/jobs.rs:430` |
| `src-tauri/src/platform` | Платформенные команды и разбор вывода | `plan` — `src-tauri/src/platform/mod.rs:129` |

## Жизненный цикл файловой операции

1. Пользователь выбирает объекты и команду.
2. Frontend выполняет preflight: источник, приёмник, конфликт, тип объекта.
3. `App` показывает выбор политики и отдельный итоговый confirm.
4. `run_task` возвращает ID сразу; backend ставит задачу в очередь.
5. `jobs` превращает задачу в команды ОС и запускает их последовательно.
6. Каждый шаг публикует снимок с ревизией, статусом, ошибками и статистикой.
7. Terminal-событие обновляет журнал и принудительно обновляет открытые папки.
8. При ошибке зависимое удаление источника не запускается.

## Большие каталоги

Защита состоит из четырёх уровней:

- backend-пагинация: обычная страница 200, максимум команды 1000;
- локальный фильтр/сортировка/count до среза;
- SSH-сервер фильтрует и сортирует, по сети отдаёт только страницу;
- React виртуализирует строки и хранит selection cache.

Session-кэш добавляет cache-first возврат: страница показывается сразу, через 300 мс выполняется фоновая сверка. Force refresh обходит кэш, но не удаляет последние данные при ошибке.

## Очередь задач

`jobs.rs` хранит до 100 снимков, выполняет задачи последовательно и поддерживает pause между командами. `useJobs` объединяет snapshot и live-события по ревизии. `BottomDock` переключает журнал и таблицу задач; footer и Esc управляют первой активной задачей.

## Сетевой слой

- Листинг: нативный `ssh` + POSIX `find/stat/awk/sort`.
- Передача: rsync при совместимости, иначе проверенный scp/tar fallback.
- Синхронизация: dry-run план до применения; checksum и mirror как явные режимы.
- Пути и host валидируются до запуска shell; имена с control-символами отвергаются.

## Инварианты безопасности

- Ни одна изменяющая операция не стартует без подтверждения.
- Source не удаляется после сетевого copy, пока copy не завершился успешно.
- No-clobber политика не превращается в скрытую перезапись.
- Ошибка listing не подменяется пустым каталогом.
- Секреты пока не хранятся в открытом виде; Stronghold находится в roadmap.
