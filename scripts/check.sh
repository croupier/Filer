#!/usr/bin/env bash
# Прогон тестов на macOS-зеркале: Windows остаётся рабочей машиной, Mac — исполнителем.
#
# rsync идёт без -t: сохранение времени исходника оставляет откатанный файл
# «свежее» сборки, и cargo показывает зелёный результат для старых исходников.
# Сверка по контрольной сумме (-c) сохраняется, а каждый переданный файл получает
# текущее время, поэтому crate пересобирается всегда.
#
# --delete не используем: на зеркале живут target, node_modules и песочница тестов.
set -euo pipefail

MAC="${FILER_MAC:-macmini-files}"
REMOTE="${FILER_MAC_REMOTE:-.filer-src}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
EXCLUDES=(
  --exclude .git
  --exclude .qoder
  --exclude .sandbox
  --exclude node_modules
  --exclude dist
  --exclude src-tauri/target
)

case "${1:-all}" in
  rust) RUN_RUST=1; RUN_TS=0; RUN_LIVE=0 ;;
  ts) RUN_RUST=0; RUN_TS=1; RUN_LIVE=0 ;;
  live) RUN_RUST=0; RUN_TS=0; RUN_LIVE=1 ;;
  all) RUN_RUST=1; RUN_TS=1; RUN_LIVE=0 ;;
  *) echo "использование: scripts/check.sh [rust|ts|live|all]" >&2; exit 2 ;;
esac

sha="$(git -C "$ROOT" rev-parse --short HEAD 2>/dev/null || echo 'no-git')"
dirty="$(git -C "$ROOT" status --porcelain 2>/dev/null | wc -l | tr -d ' ')"
echo "==> Windows @ $sha ($dirty изменённых файлов) -> $MAC:~/$REMOTE"

rsync -rlpc -e ssh "${EXCLUDES[@]}" "$ROOT/" "$MAC:$REMOTE/"
echo "==> зеркало обновлено"

# Параметры уходят аргументами: ssh не пробрасывает переменные окружения,
# а пути toolchain раскрывает уже удалённый bash.
ssh "$MAC" "bash -s -- $RUN_RUST $RUN_TS $RUN_LIVE '$REMOTE'" <<'REMOTE_SCRIPT'
set -euo pipefail
RUN_RUST="$1"
RUN_TS="$2"
RUN_LIVE="$3"
REMOTE="$4"
export PATH="$PATH:/nix/store/6ks3pm4wf78b4nir9biqy99hbld903yp-cargo-1.95.0/bin:/nix/store/r2pi7zvrvcrbhqnc9yjd08qhi7d0l6p7-rustc-wrapper-1.95.0/bin:/opt/homebrew/bin:$HOME/.nvm/versions/node/v22.20.0/bin"
cd ~/"$REMOTE"

if [ "$RUN_RUST" = 1 ]; then
  echo '==> cargo test --lib'
  if ! (cd src-tauri && cargo test --lib >/tmp/filer-check-rust.log 2>&1); then
    grep -vE '\.\.\. (ok|ignored)$' /tmp/filer-check-rust.log
    echo '!! Rust-тесты упали: ssh macmini-files cat /tmp/filer-check-rust.log'
    exit 1
  fi
  grep -E 'test result:' /tmp/filer-check-rust.log
fi

if [ "$RUN_LIVE" = 1 ]; then
  # Живые тесты помечены #[ignore] и берут адреса из окружения. Формат — host:/path:
  # с голым именем хоста FILER_MAC_SSH девять тестов падают на собственной проверке
  # входа (замер 05.12.2026), и в отчёте не отличить продукт от неверного запуска.
  echo '==> cargo test --lib -- --ignored'
  if ! (cd src-tauri \
    && FILER_SYNC_REMOTE=localhost:/tmp/filer-x-check/contour-live \
       FILER_MAC_SSH=localhost:/tmp/filer-x-check/contour-ssh \
       cargo test --lib -- --ignored --test-threads=1 >/tmp/filer-check-live.log 2>&1); then
    grep -A5 '^---- ' /tmp/filer-check-live.log || true
    echo '!! Живые тесты упали: ssh macmini-files cat /tmp/filer-check-live.log'
    exit 1
  fi
  grep -E 'test result:' /tmp/filer-check-live.log
fi

if [ "$RUN_TS" = 1 ]; then
  echo '==> tsc --noEmit'
  npx tsc --noEmit
  echo '==> vitest run'
  if ! npx vitest run >/tmp/filer-check-ts.log 2>&1; then
    tail -60 /tmp/filer-check-ts.log
    echo '!! Фронтенд-тесты упали: ssh macmini-files cat /tmp/filer-check-ts.log'
    exit 1
  fi
  grep -E 'Test Files|Tests ' /tmp/filer-check-ts.log
fi
REMOTE_SCRIPT

echo "==> готово"
