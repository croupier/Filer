#!/usr/bin/env bash
# Живой GUI-контур на Linux: собранный бинарник в сеансе Xfce гостя filer-linux.
#
# Площадка нужна потому, что на Windows живой прогон упирается в чужое
# возвышенное окно: SetCursorPos отклоняется UIPI, и клики не проходят вообще
# (#216). В гостю такой преграды нет, и там же видно то, чего на Windows и macOS
# не снять: корзина `gio trash` и GNU-рантайм.
#
# Наблюдение - AT-SPI (WebKitGTK отдаёт DOM WebView в дерево доступности),
# управление - xdotool, кадр - scrot. Всё это делает run.py, здесь только
# доставка дерева и запуск: гость живёт в сети хоста (192.168.64.2) и с
# Windows недостижим, поэтому прыжка через Mac никуда не деть.
#
# Дерево берётся из чистого HEAD, как в check-linux.sh: в этом же репозитории
# работает линия переноса функций TC, и её незакоммиченные правки иначе
# осели бы в прогоне.
set -euo pipefail

MAC="${FILER_MAC:-macmini-files}"
REMOTE="${FILER_MAC_REMOTE:-.filer-src-linux}"
GUEST="${FILER_LINUX_GUEST:-filer-linux}"
GUEST_REMOTE="${FILER_LINUX_REMOTE:-.filer-src}"
GUEST_SSH="${FILER_LINUX_SSH:-admin}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

case "${1:-run}" in
  sync) RUN_BUILD=0; RUN_GUI=0 ;;
  build) RUN_BUILD=1; RUN_GUI=0 ;;
  run) RUN_BUILD=0; RUN_GUI=1 ;;
  all) RUN_BUILD=1; RUN_GUI=1 ;;
  *) echo "использование: scripts/gui-linux/check.sh [sync|build|run|all]" >&2; exit 2 ;;
esac

sha="$(git -C "$ROOT" rev-parse --short HEAD 2>/dev/null || echo '')"
[ -n "$sha" ] || { echo "!! нет git-HEAD: прогон привязан к коммиту" >&2; exit 2; }
echo "==> Windows @ $sha -> $MAC:~/$REMOTE -> $GUEST"

[ "$REMOTE" = .filer-src-linux ] || {
  echo "!! FILER_MAC_REMOTE=$REMOTE: зеркало очищается целиком, разрешено только .filer-src-linux" >&2
  exit 2
}
git -C "$ROOT" archive --format=tar HEAD | ssh "$MAC" "rm -rf ~/$REMOTE && mkdir -p ~/$REMOTE && tar -xmf - -C ~/$REMOTE"

# Скрипт уезжает отдельно от archive: им можно итерировать до коммита.
scp -q "$ROOT/scripts/gui-linux/run.py" "$MAC:/tmp/filer-linux-gui-run.py"

# Скрипт для Mac пишется файлом: ssh внутри `bash -s <<HEREDOC` унаследовал бы
# тот же stdin и съел остаток скрипта, а прогон вышел бы с кодом 0.
cat >/tmp/filer-linux-gui-mac.sh <<'MAC_SCRIPT'
set -euo pipefail
RUN_BUILD="$1"; RUN_GUI="$2"; REMOTE="$3"; GUEST="$4"; GUEST_SSH="$5"; GUEST_REMOTE="$6"; SHA="$7"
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
gssh "mkdir -p ~/$GUEST_REMOTE/scripts/gui-linux"
scp -q -i "$key" -o StrictHostKeyChecking=accept-new /tmp/filer-linux-gui-run.py \
  "$GUEST_SSH@$ip:~/$GUEST_REMOTE/scripts/gui-linux/run.py"
echo "==> гость $ip обновлён до $SHA"

if [ "$RUN_BUILD" = 1 ]; then
  echo '==> npx tauri build --no-bundle (Linux)'
  # Гостевой скрипт - файлом: `tart exec` и ssh-over-ssh не читают stdin, а
  # вложенные кавычки ломают export PATH. PATH в госте без явного экспорта не
  # содержит ~/.cargo/bin и /usr/local/bin, и npx там просто нет.
  cat >/tmp/filer-linux-guest-build.sh <<'GUEST_BUILD'
set -euo pipefail
GUEST_REMOTE="$1"
export PATH="$HOME/.cargo/bin:/usr/local/bin:/usr/bin:/bin"
# Сеанс обязателен: без D-Bus и X бинарник соберётся, но окно потом
# не зарегистрируется в AT-SPI.
export DISPLAY=:0
export XAUTHORITY="$HOME/.Xauthority"
export DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$(id -u)/bus"
cd "$HOME/$GUEST_REMOTE"
npx tauri build --no-bundle
ls -l src-tauri/target/release/filer
GUEST_BUILD
  scp -q -i "$key" -o StrictHostKeyChecking=accept-new /tmp/filer-linux-guest-build.sh \
    "$GUEST_SSH@$ip:/tmp/filer-linux-guest-build.sh"
  if ! gssh "bash /tmp/filer-linux-guest-build.sh '$GUEST_REMOTE'" >/tmp/filer-linux-build.log 2>&1; then
    tail -40 /tmp/filer-linux-build.log
    echo '!! сборка упала: ssh macmini-files cat /tmp/filer-linux-build.log'
    exit 1
  fi
  tail -3 /tmp/filer-linux-build.log
fi

if [ "$RUN_GUI" = 1 ]; then
  echo '==> живой GUI-прогон (AT-SPI + xdotool + scrot)'
  # -u обязателен: без TTY stdout буферится блоками, и прогон, убитый на середине,
  # не печатает ни строки — остаётся только код возврата (замер 06.12.2026:
  # `exit 0` и пустой отчёт).
  gssh "python3 -u ~/$GUEST_REMOTE/scripts/gui-linux/run.py"
fi
MAC_SCRIPT
scp -q /tmp/filer-linux-gui-mac.sh "$MAC:/tmp/filer-linux-gui-mac.sh"
ssh -n "$MAC" "bash /tmp/filer-linux-gui-mac.sh $RUN_BUILD $RUN_GUI '$REMOTE' '$GUEST' '$GUEST_SSH' '$GUEST_REMOTE' '$sha'"
rm -f /tmp/filer-linux-gui-mac.sh

echo "==> готово"
