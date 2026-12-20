#!/usr/bin/env bash
# Запускать после чтения INSTALL.md из проверенной копии репозитория.
set -euo pipefail
umask 077
cd "$(dirname "$0")"
app="$(pwd -P)"
export PATH="$app/.runtime/node/bin:$PATH:/usr/local/bin:/opt/homebrew/bin"
case "$(uname -s)" in
  Linux) system=linux ;;
  Darwin) system=darwin ;;
  *) echo 'Для установки нужен Linux или macOS.' >&2; exit 1 ;;
esac
crm_node_ready() {
  command -v node >/dev/null && command -v npm >/dev/null &&
    node -e 'const [m,n]=process.versions.node.split(".").map(Number);process.exit(m>22||m===22&&n>=13?0:1)' 2>/dev/null
}
if ! crm_node_ready; then
  for dir in "$HOME"/.nvm/versions/node/v24.*/bin "$HOME"/.nvm/versions/node/v22.*/bin; do
    if [[ -x "$dir/node" && -x "$dir/npm" ]] && PATH="$dir:$PATH" crm_node_ready; then
      export PATH="$dir:$PATH"
      break
    fi
  done
fi
if ! crm_node_ready; then
  if [[ " $* " == *" --check "* || " $* " == *" --check-whatsapp "* ]]; then echo 'Нет подходящего Node.js для проверки.' >&2; exit 1; fi
  if [[ -e .runtime/node ]]; then echo 'Проверьте имеющийся каталог .runtime/node.' >&2; exit 1; fi
  case "$(uname -m)" in
    x86_64|amd64) arch=x64 ;;
    aarch64|arm64) arch=arm64 ;;
    *) echo 'Установите Node.js 24 и npm для этой архитектуры, затем повторите.' >&2; exit 1 ;;
  esac
  echo 'Загружаю Node.js 24 в папку CRM с проверкой SHA-256.'
  mkdir -p .runtime
  stage="$(mktemp -d "$app/.runtime/node.XXXXXXXX")"
  base=https://nodejs.org/dist/latest-v24.x
  (
    cd "$stage"
    curl --proto '=https' -fsS --retry 3 --connect-timeout 20 "$base/SHASUMS256.txt" -o SHA256
    file="$(awk -v suf="-$system-$arch.tar.gz" '$2 ~ /^node-v24\.[0-9]+\.[0-9]+-/ && substr($2,length($2)-length(suf)+1)==suf {print $2}' SHA256)"
    [[ "$file" =~ ^node-v24\.[0-9]+\.[0-9]+-$system-$arch\.tar\.gz$ ]] || { echo 'Не найден архив Node.js 24.' >&2; exit 1; }
    curl --proto '=https' -fsS --retry 3 --connect-timeout 20 "$base/$file" -o "$file"
    awk -v f="$file" '$2==f' SHA256 > expected
    if command -v sha256sum >/dev/null; then sha256sum -c expected; else shasum -a 256 -c expected; fi
    mkdir node
    tar -xzf "$file" -C node --strip-components=1
    ./node/bin/node --version
    mv node "$app/.runtime/node"
    unlink "$file"
    unlink expected
    unlink SHA256
  )
  rmdir "$stage"
  hash -r
fi
crm_node_ready || { echo 'Нужен Node.js 24 с npm.' >&2; exit 1; }
if [[ $# -eq 1 && "$1" == --check-whatsapp ]]; then
  [[ -f node_modules/whatsapp-web.js/package.json && -f node_modules/qrcode/package.json ]] ||
    { echo 'Сначала установите зависимости CRM через bash install.sh.' >&2; exit 1; }
  # В systemd CRM работает с NoNewPrivileges=true.
  if [[ "$system" == linux ]] && command -v setpriv >/dev/null; then
    exec setpriv --no-new-privs node "$app/lab/whatsapp-qr-check.mjs"
  fi
  exec node "$app/lab/whatsapp-qr-check.mjs"
fi
exec node "$app/bootstrap.mjs" "$@"
