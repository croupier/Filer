# Тестовая стратегия Filer

## Цель

Популярные функции доноров должны проверяться воспроизводимо. Ручные GUI-клики нужны только для визуальной регрессии и сценариев, которые нельзя надёжно смоделировать.

## Пирамида

### 1. Rust unit/integration

Проверяют планировщики, preflight, конфликты, разбор вывода, очередь, watchdog, sync plan и платформенные политики.

```bash
cargo test --manifest-path src-tauri/Cargo.toml --lib
```

На Windows реальные тесты Robocopy/PowerShell используют только `.sandbox/filer-x-check`. На macOS используются `.sandbox/filer-x-check` и `/tmp/filer-x-check`.

### 2. Frontend unit/component/hook

Проверяют session-кэш, демо-выборку, `useJobs`, `TasksPanel` и `BottomDock`.

```bash
pnpm test
pnpm test:watch
pnpm build
```

Текущее покрытие: 5 файлов, 18 тестов. Следующий слой — `FilePanel`, диалоги подтверждений и `App`.

### 3. Tauri IPC

Проверяют контракты команд, camelCase-аргументы, события, восстановление snapshot и реальные ответы backend. Пока покрыты частично через Rust и моки frontend.

### 4. GUI

Проверяет визуальную доступность, фокус, горячие клавиши, confirm flow, drag&drop и реакцию на длинные операции.

- Windows: Computer Use, только фейковые данные, без терминалов и системных настроек.
- macOS: AX-риг и локальный Terminal helper; прямой SSH `screencapture` запрещён TCC.
- Приложение из `/tmp` может не отдать AX-дерево macOS; для GUI использовать каталог с корректной sandbox-подписью.

## Матрица окружений

| Проверка | Windows | macOS |
|---|---|---|
| Frontend tests | разрешены | разрешены |
| Rust tests | разрешены в песочнице | разрешены |
| Production build | разрешён | разрешён |
| Bundle | MSI после стабилизации | app/DMG |
| GUI | разрешён, desktop не блокировать | AX/TCC helper |
| Сеть | тестовый SSH/Mac | `localhost`, `/tmp/filer-x-check` |

## Правила

- Тесты запускаются после реальных изменений кода.
- Реальные каталоги пользователя не используются.
- Каждая новая популярная функция получает тест до или вместе с реализацией.
- Ошибка не должна «проходить» как пустой результат.
- Для частичных операций проверяются и сохранённые изменения, и отказ зависимых шагов.
- После изменения контракта обновляются CHANGELOG и матрица паритета.

## Ближайшие тесты

1. `FilePanel`: cache-hit, force refresh, page navigation, hidden selection.
2. Диалоги: copy/move/rename/create/delete/sync cancel и confirm.
3. `App`: очередь, snapshot recovery, отсутствие дублей журнала.
4. Tauri IPC: `list_directory`, `list_remote_directory`, `run_task`, `list_jobs`.
5. Fault injection: disk full, обрыв SSH, зависший pipe, завершение с потомками.
