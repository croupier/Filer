#!/usr/bin/env bash
# Прогон тестов на Linux-госте: Ubuntu 24.04 arm64 в tart на Mac mini.
#
# Гость нужен для GNU-рантайма, которого нет ни на Windows, ни на macOS-зеркале:
# GNU tar, GNU coreutils stat, sha512sum и живая корзина `gio trash` внутри
# пользовательского сеанса Xfce. Windows и macOS этим контуром не покрываются.
#
# Маршрут дерева — два прыжка: Windows -> зеркало на Mac -> гость. Гостевой
# адрес 192.168.64.2 лежит в виртуальной сети хоста и с Windows недостижим.
#
# Первый прыжок берёт НЕ рабочее дерево, а чистый HEAD через `git archive`.
# В этом же репозитории работает вторая линия (перенос функций TC), и её
# незакоммиченные правки осели бы в моих замерах: цифры перестали бы
# относиться к конкретному коммиту. Отдельный каталог на Mac
# (`.filer-src-linux`) добавлен по той же причине — общий `~/.filer-src`
# перетирается каждым прогоном обеих линий.
#
# Гостевой каталог остаётся `.filer-src`: тёплый `target/` и `node_modules`
# принадлежат только этой линии, а rsync без `-t` даёт переданным файлам текущее
# время, поэтому crate пересобирается всегда.
#
# Гость перезапускаем ВНУТРИ (`systemctl reboot`), а не остановкой хостом, и образ
# держим на внутреннем томе Mac mini. Замер 05.12.2026: внешний USB-том отвалился
# посреди записи, и после обратного монтирования в госте остались первые
# 8 388 608 Б бинарников, а конфигурационный файл пропал вовсе. Чистая
# перезагрузка при этом сохранила и тулчейн 505 МБ, и контрольный файл 200 МиБ.
set -euo pipefail

MAC="${FILER_MAC:-macmini-files}"
REMOTE="${FILER_MAC_REMOTE:-.filer-src-linux}"
GUEST="${FILER_LINUX_GUEST:-filer-linux}"
GUEST_REMOTE="${FILER_LINUX_REMOTE:-.filer-src}"
GUEST_SSH="${FILER_LINUX_SSH:-admin}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

case "${1:-all}" in
  rust) RUN_RUST=1; RUN_TS=0 ;;
  ts) RUN_RUST=0; RUN_TS=1 ;;
  all) RUN_RUST=1; RUN_TS=1 ;;
  *) echo "использование: scripts/check-linux.sh [rust|ts|all]" >&2; exit 2 ;;
esac

sha="$(git -C "$ROOT" rev-parse --short HEAD 2>/dev/null || echo '')"
[ -n "$sha" ] || { echo "!! нет git-HEAD: прогон привязан к коммиту" >&2; exit 2; }
dirty="$(git -C "$ROOT" status --porcelain 2>/dev/null | wc -l | tr -d ' ')"
echo "==> Windows @ $sha (в дереве $dirty изменённых файлов, в прогон они не идут) -> $MAC:~/$REMOTE -> $GUEST"

# `git archive HEAD` отдаёт только отслеживаемые файлы коммита: ни .git, ни
# .sandbox, ни target, ни чужие незакоммиченные правки. Каталог очищается перед
# распаковкой: archive не умеет --delete, а оставшийся файл удалённого модуля
# уехал бы в гость и собрался там.
#
# Очистка разрешена только для собственного зеркала: в общем `~/.filer-src`
# живут тёплые target и node_modules второй линии, и там же идёт прогон `check.sh`.
[ "$REMOTE" = .filer-src-linux ] || {
  echo "!! FILER_MAC_REMOTE=$REMOTE: этот прогон чистит зеркало, разрешено только .filer-src-linux" >&2
  exit 2
}
git -C "$ROOT" archive --format=tar HEAD | ssh "$MAC" "rm -rf ~/$REMOTE && mkdir -p ~/$REMOTE && tar -xmf - -C ~/$REMOTE"

# Параметры уходят аргументами: ssh не пробрасывает переменные окружения, а
# `tart exec` не читает stdin и склеивает argv без кавычек — поэтому гостевой
# скрипт сначала копируется файлом.
#
# Скрипт для Mac тоже уезжает файлом, а не heredoc-ом в stdin: `ssh` внутри
# `bash -s` наследует тот же stdin и съедает остаток скрипта. Замер 05.12.2026:
# добавленный вызов гостя без `-n` молча поглотил половину прогона, и скрипт
# вышел с кодом 0, ничего не проверив.
MAC_TMP="/tmp/filer-linux-mac-script.sh"
cat >"$MAC_TMP" <<'MAC_SCRIPT'
set -euo pipefail
RUN_RUST="$1"; RUN_TS="$2"; REMOTE="$3"; GUEST="$4"; GUEST_SSH="$5"; GUEST_REMOTE="$6"; SHA="$7"
export PATH="/opt/homebrew/bin:$PATH"

ip="$(tart ip "$GUEST")"
[ -n "$ip" ] || { echo "!! tart не вернул адрес $GUEST: гость запущен?" >&2; exit 3; }
key="$HOME/.ssh/id_filer_vm"
gssh() { ssh -n -i "$key" -o BatchMode=yes -o StrictHostKeyChecking=accept-new "$GUEST_SSH@$ip" "$@"; }

rsync -rlpc -e "ssh -i $key -o StrictHostKeyChecking=accept-new" \
  --exclude .git --exclude .qoder --exclude .sandbox \
  --exclude node_modules --exclude dist --exclude src-tauri/target \
  "$HOME/$REMOTE/" "$GUEST_SSH@$ip:$GUEST_REMOTE/"
gssh "echo '$SHA' > ~/$GUEST_REMOTE/.FILER_SHA"
echo "==> гость $ip обновлён до $SHA"

cat >/tmp/filer-guest-check.sh <<'GUEST_SCRIPT'
set -euo pipefail
RUN_RUST="$1"; RUN_TS="$2"; GUEST_REMOTE="$3"
export PATH="$HOME/.cargo/bin:/usr/local/bin:$PATH"
cd "$HOME/$GUEST_REMOTE"

if [ "$RUN_RUST" = 1 ]; then
  echo '==> cargo test --lib (Linux)'
  if ! (cd src-tauri && cargo test --lib >/tmp/filer-linux-rust.log 2>&1); then
    grep -A12 '^---- ' /tmp/filer-linux-rust.log | head -60 || true
    echo '!! Rust-тесты упали: ssh гость -> cat /tmp/filer-linux-rust.log'
    exit 1
  fi
  grep -E 'test result:' /tmp/filer-linux-rust.log
fi

if [ "$RUN_TS" = 1 ]; then
  echo '==> tsc --noEmit (Linux)'
  npx tsc --noEmit
  echo '==> vitest run (Linux)'
  if ! npx vitest run >/tmp/filer-linux-ts.log 2>&1; then
    tail -60 /tmp/filer-linux-ts.log
    echo '!! Фронтенд-тесты упали: ssh гость -> cat /tmp/filer-linux-ts.log'
    exit 1
  fi
  grep -E 'Test Files|Tests |Duration' /tmp/filer-linux-ts.log
fi
GUEST_SCRIPT

scp -q -i "$key" -o StrictHostKeyChecking=accept-new /tmp/filer-guest-check.sh "$GUEST_SSH@$ip:/tmp/filer-guest-check.sh"
gssh "bash /tmp/filer-guest-check.sh $RUN_RUST $RUN_TS '$GUEST_REMOTE'"
MAC_SCRIPT
scp -q "$MAC_TMP" "$MAC:/tmp/filer-linux-mac-script.sh"
ssh -n "$MAC" "bash /tmp/filer-linux-mac-script.sh $RUN_RUST $RUN_TS '$REMOTE' '$GUEST' '$GUEST_SSH' '$GUEST_REMOTE' '$sha'"
rm -f "$MAC_TMP"

echo "==> готово"
