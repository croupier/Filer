# Архитектура Filer

## Слои

```text
React UI
  App / MenuBar / Toolbar / FilePanel / BottomDock / TasksPanel / Dialog
        |
        | Tauri invoke + events
        v
Rust commands
  files / capacity / publish / remote / sync / jobs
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
| `src/App.tsx` | Состояние панелей, диалоги, подтверждения, запуск задач, sync flow | `startTask`, `confirmTransfer`, `runTransferChecks`, `askRename`, `askCreate`, `syncFlow` |
| `src/components/FilePanel.tsx` | Вкладки, listing, поиск, сортировка, выделение, пагинация, виртуализация, session-кэш | `loadDirectory`, `applyDirectoryPage`, `directorySessionKey`, `onListKeyDown` |
| `src/lib/directoryCache.ts` | Чистые операции над LRU-кэшем страниц | `DIRECTORY_CACHE_LIMITS`, `directoryViewKey`, `readCachedDirectoryPage`, `writeCachedDirectoryPage`, `directoryCacheStats` |
| `src/lib/useJobs.ts` | React-снимок очереди, live-события, управление | `useJobs` |
| `src-tauri/src/lib.rs` | Регистрация Tauri-команд, внутренний CLI публикации | `run`, `run_internal_publish` |
| `src-tauri/src/files.rs` | Локальный listing и preflight copy/move/rename/create | `list_directory`, `read_directory_page`, `read_directory_filtered`, `ensure_directory_limit` |
| `src-tauri/src/capacity.rs` | Пред-проверка свободного места и inodes, разбор ошибок ОС | `local_transfer_capacity`, `evaluate_capacity`, `parse_df_blocks`, `explain_os_error` |
| `src-tauri/src/publish.rs` | Атомарная публикация staging-объекта внутри процесса приложения | `parse_args`, `run` |
| `src-tauri/src/remote.rs` | SSH listing, пред-проверка и файловые команды | `list_remote_directory`, `ssh_command`, `find_remote_transfer`, `remote_capacity` |
| `src-tauri/src/sync.rs` | Выбор движка, dry-run план, apply, copy/move по сети, удалённая публикация | `build_plan`, `sync_plan`, `apply_commands`, `remote_publish` |
| `src-tauri/src/jobs.rs` | Очередь, процесс, watchdog, пауза, отмена, статистика | `run_task`, `worker_loop` |
| `src-tauri/src/platform` | Платформенные команды и разбор вывода | `plan` |

Ссылки даны по именам символов: номера строк в этом документе устаревают на каждом коммите.

## Жизненный цикл файловой операции

1. Пользователь выбирает объекты и команду.
2. Frontend выполняет preflight: источник, приёмник, конфликт, тип объекта, свободное место и inodes.
3. `App` показывает выбор политики и отдельный итоговый confirm; повтор команды во время пред-проверки игнорируется.
4. `run_task` возвращает ID сразу; backend ставит задачу в очередь вместе с человеческим заголовком (`JobEvent.title` постоянен, `label` меняется на каждом шаге) — таблица задач показывает заголовок первой строкой.
5. `jobs` превращает задачу в команды ОС; copy/move сначала кладёт данные в staging рядом с приёмником.
6. Публикация (`--internal-publish` локально, `remote_publish` по SSH) выполняет атомарную замену, объединяет каталоги через резервную копию и откатывает цель при неудаче.
7. Источник удаляется только после успешной публикации.
8. Шаги очистки временных путей выполняются и при отмене; неисполненная очистка остаётся предупреждением, а не ошибкой операции.
9. Каждый шаг публикует снимок с ревизией, статусом, ошибками и статистикой.
10. Terminal-событие обновляет журнал и принудительно обновляет открытые папки.
11. При ошибке зависимое удаление источника не запускается.

## Большие каталоги

Защита состоит из четырёх уровней:

- backend-пагинация: обычная страница 200, максимум команды 1000, локальный listing ограничен 100 000 объектов — сверх лимита это ошибка с подсказкой про поиск, а не молчаливый обрезок;
- локальный фильтр/сортировка/count до среза;
- SSH-сервер фильтрует и сортирует, по сети отдаёт только страницу;
- React виртуализирует строки и хранит selection cache.

Session-кэш добавляет cache-first возврат: страница показывается сразу, через 300 мс выполняется фоновая сверка. Force refresh обходит кэш, но не удаляет последние данные при ошибке. Бюджет кэша — 12 представлений по 8 страниц и 2 000 объектов выделения; устаревшие представления вытесняются LRU. Кэш привязан к сессии: при переходе между локальным каталогом и другим SSH-хостом снимок гасится целиком.

## Очередь задач

`jobs.rs` хранит до 100 снимков, выполняет задачи последовательно и поддерживает pause между командами. `useJobs` объединяет snapshot и live-события по ревизии. `BottomDock` переключает журнал и таблицу задач; footer и Esc управляют первой активной задачей.

## Сетевой слой

- Листинг: нативный `ssh` + POSIX `find/stat/awk/sort`.
- Передача: rsync при совместимости, иначе проверенный scp/tar fallback.
- Синхронизация: dry-run план до применения; checksum и mirror как явные режимы.
- Пути и host валидируются до запуска shell; имена с control-символами отвергаются.

## Инварианты безопасности

- Ни одна изменяющая операция не стартует без подтверждения.
- Одна запущенная операция получает одно подтверждение.
- Source не удаляется после сетевого copy, пока copy не завершился успешно.
- No-clobber политика не превращается в скрытую перезапись: замена идёт через staging и атомарную публикацию.
- Небезопасное имя не преобразуется в другой файл; одинаковые финальные имена блокируются до первого изменения.
- Ошибка listing не подменяется пустым каталогом.
- Ответ загрузки не применяется к закрытой вкладке.
- Секреты пока не хранятся в открытом виде; Stronghold находится в roadmap.
