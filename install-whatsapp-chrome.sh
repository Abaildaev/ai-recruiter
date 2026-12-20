#!/usr/bin/env bash
# Для WhatsApp Web на Ubuntu amd64. Служба CRM и браузер работают от обычного пользователя.
set -euo pipefail
umask 022
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
fail() { echo "$1" >&2; exit 1; }

case "$*" in
  '') download_only=0 ;;
  --verify-download) download_only=1 ;;
  *) fail 'Использование — bash install-whatsapp-chrome.sh [--verify-download]' ;;
esac

if (( ! download_only )); then
  for browser in /usr/bin/google-chrome-stable /usr/bin/google-chrome /usr/bin/chromium /usr/bin/chromium-browser /snap/bin/chromium; do
    if [[ -x "$browser" ]]; then
      echo "Найден браузер $browser. Для проверки выполните bash install.sh --check-whatsapp."
      exit 0
    fi
  done
  (( EUID == 0 )) || fail 'Для установки пакета Chrome нужны права администратора Ubuntu.'
fi

[[ -r /etc/os-release ]] && grep -Eq '^ID="?ubuntu"?$' /etc/os-release || fail 'Этот установщик Chrome предназначен для Ubuntu.'
[[ "$(dpkg --print-architecture)" == amd64 ]] || fail 'Для этой архитектуры установите совместимый Chromium и проверьте получение QR.'
if (( ! download_only )); then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update
  # На минимальной Ubuntu пакет gpg без рекомендованных пакетов не устанавливает агент.
  apt-get install --no-remove --no-install-recommends -y ca-certificates curl gpg gpg-agent
fi

# Временный источник APT. Ключ Google разрешён только для этого источника.
work="$(mktemp -d /var/tmp/recruiter-chrome.XXXXXXXX)"
trap 'rm -rf -- "$work"' EXIT
cd "$work"
chmod 755 "$work"
mkdir -m700 gnupg
export GNUPGHOME="$work/gnupg"
# https://www.google.com/linuxrepositories/
fingerprint=EB4C1BFD4F042F6DDDCCEC917721F63BD38B4796
curl -q --proto '=https' -fsS --retry 3 --max-time 60 https://dl.google.com/linux/linux_signing_key.pub -o google.asc
gpg --batch --quiet --import google.asc
gpg --batch --export "$fingerprint" > google.gpg
[[ -s google.gpg ]] || fail 'Проверьте действующий ключ на странице Google Linux Repositories.'
printf 'deb [arch=amd64 signed-by=%s/google.gpg] https://dl.google.com/linux/chrome/deb/ stable main\n' "$work" > google.list
mkdir lists cache
options=(-o "Dir::Cache=$work/cache" -o "Dir::Etc::sourcelist=$work/google.list" -o Dir::Etc::sourceparts=- -o "Dir::State::lists=$work/lists" -o Acquire::Retries=3)
apt-get "${options[@]}" update
apt-get "${options[@]}" download google-chrome-stable:amd64
files=(google-chrome-stable_*_amd64.deb)
[[ ${#files[@]} == 1 && -f "${files[0]}" ]] || fail 'Не удалось получить пакет Chrome.'
deb="$work/${files[0]}"
[[ "$(dpkg-deb -f "$deb" Package)" == google-chrome-stable ]] || fail 'Неверный пакет Chrome.'
echo "APT проверил пакет Chrome $(dpkg-deb -f "$deb" Version)."
if (( download_only )); then exit 0; fi

apt-get install --no-remove --no-install-recommends -y "$deb"
[[ -x /usr/bin/google-chrome-stable ]] || fail 'После установки Chrome не найден.'
echo 'Chrome установлен. Проверьте QR от пользователя CRM.'
