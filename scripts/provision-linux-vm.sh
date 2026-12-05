#!/usr/bin/env bash
# Подготовка Linux-ВМ (Ubuntu 24.04 arm64 в tart) до состояния живого исполнителя:
# рабочий стол с сессией, тулчейн сборки Tauri и инструменты наблюдения за GUI.
#
# Исполняется ВНУТРИ гостя от root: sudo bash -s < scripts/provision-linux-vm.sh
# Пользователь гостя по умолчанию — admin (домашний каталог /home/admin).
#
# Песочница та же, что на macOS-зеркале: ~/.filer-src с .sandbox/filer-x-check.
# Реальные каталоги пользователя в госте не используются, гость одноразовый.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive

NODE_VERSION="${NODE_VERSION:-22.20.0}"
PNPM_VERSION="${PNPM_VERSION:-10.13.1}"
GUEST_USER="${GUEST_USER:-admin}"

# Скачивание с повторами: needrestart после установки GTK перезапускает
# systemd-resolved прямо посреди прогона, и первый ход падал на кратковременном
# «Could not resolve host: nodejs.org».
fetch() {
  local i
  for i in 1 2 3; do
    if curl -fsSL --connect-timeout 15 --retry 2 "$1" -o "$2"; then
      return 0
    fi
    echo "попытка $i: не скачан $1" >&2
    sleep 10
  done
  return 1
}

apt-get update

# Имена проверяем до транзакции: из-за одного неизвестного пакета apt отвергает
# весь вызов, и первый прогон оборвался на установке рабочего стола.
install_checked() {
  local flags=()
  while [ "${1#-}" != "$1" ]; do flags+=("$1"); shift; done
  local p missing=0
  for p in "$@"; do
    # Без grep -q: досрочный выход убивает apt-cache по SIGPIPE, а pipefail
    # превращает это в «пакета нет» даже для установленного.
    if ! apt-cache policy "$p" 2>/dev/null | grep 'Candidate: [0-9]' >/dev/null; then
      echo "НЕТ ПАКЕТА: $p" >&2
      missing=$((missing + 1))
    fi
  done
  [ "$missing" -eq 0 ] || return 3
  apt-get install -y "${flags[@]}" "$@"
}

install_checked sudo curl ca-certificates rsync git openssh-server unzip xz-utils x11-utils

# Рабочий стол ставим с recommends: часть компонентов сеанса тянется именно ими.
# Корзина в Ubuntu — gvfs + gvfs-backends, пакета gvfs-daemon здесь нет.
install_checked xfce4 xfce4-terminal lightdm dbus-x11 at-spi2-core shared-mime-info \
  gvfs gvfs-backends xdotool scrot python3-gi python3-dbus gir1.2-atspi-2.0 gir1.2-gtk-3.0

# Сборка Tauri на Linux: webkit2gtk-4.1 и GTK-слой. Здесь recommends отключаем —
# они тащат демо-приложения и полный мультимедийный стек на сотни мегабайт.
install_checked --no-install-recommends build-essential pkg-config libwebkit2gtk-4.1-dev \
  libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev libssl-dev libxdo-dev
apt-get clean

# Своп — страховка от OOM при линковке release-crate в 8 ГиБ ОЗУ гостя.
if [ ! -e /swapfile ]; then
  fallocate -l 6GiB /swapfile
  chmod 600 /swapfile
  mkswap /swapfile >/dev/null
  swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || printf '/swapfile none swap sw 0 0\n' >> /etc/fstab
fi

# Node и pnpm архивами: apt в 24.04 даёт Node 18, а vite 7 требует не ниже 20.19.
# Версии совпадают с рабочим окружением (node 22.20.0 на macOS-зеркале, pnpm 10.13.1 на Windows).
ARCH="$(dpkg --print-architecture)"
fetch "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-${ARCH}.tar.xz" /tmp/node.tar.xz
tar -xJf /tmp/node.tar.xz -C /opt
ln -sfn "/opt/node-v${NODE_VERSION}-linux-${ARCH}" /opt/node
for b in node npm npx; do ln -sf "/opt/node/bin/$b" "/usr/local/bin/$b"; done
"/opt/node/bin/npm" i -g "pnpm@${PNPM_VERSION}"
ln -sf /opt/node/bin/pnpm /usr/local/bin/pnpm
ln -sf /opt/node/bin/pnpx /usr/local/bin/pnpx
rm -f /tmp/node.tar.xz

# Rust ставим от имени пользователя гостя: rustup пишет в $HOME, и под root
# он осел бы в /root, чего прогоны из-под admin не увидят.
fetch "https://sh.rustup.rs" /tmp/rustup-init
chmod 0755 /tmp/rustup-init
sudo -u "$GUEST_USER" env HOME="/home/$GUEST_USER" /tmp/rustup-init -y --profile minimal --default-toolchain stable
rm -f /tmp/rustup-init

# Графическая сессия с автологином: gio trash и AT-SPI работают только внутри
# пользовательского сеанса с сессионной D-Bus-шиной.
systemctl set-default graphical.target
mkdir -p /etc/lightdm/lightdm.conf.d
cat > /etc/lightdm/lightdm.conf.d/50-filer-autologin.conf <<LIGHTDM
[Seat:*]
autologin-user=${GUEST_USER}
autologin-user-timeout=0
user-session=xfce
LIGHTDM

# Мост ATK включаем на уровне окружения: без него WebKitGTK не отдаёт дерево
# доступности, и проверка остаётся только пиксельной.
if ! grep -q 'GTK_MODULES' /etc/environment 2>/dev/null; then
  cat >> /etc/environment <<'ENV'
GTK_MODULES=gail:atk-bridge
NO_AT_BRIDGE=0
ACCESSIBILITY_ENABLED=1
QT_ACCESSIBILITY=1
ENV
fi

systemctl enable ssh

echo "PROVISION_OK node=$(/usr/local/bin/node -v) pnpm=$(/usr/local/bin/pnpm -v) rust=$(sudo -u "$GUEST_USER" HOME="/home/$GUEST_USER" /home/$GUEST_USER/.cargo/bin/cargo --version 2>/dev/null || echo 'установится')"
