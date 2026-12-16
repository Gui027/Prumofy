#!/bin/sh
# Configura as credenciais do app da Meta sem exibir a chave secreta no terminal.
set -eu

app_id=${1:?informe o ID do aplicativo}
config_id=${2:?informe o ID da configuração de login}
root=/opt/prumo
env_file="$root/.env"
[ -f "$env_file" ]
[ -f "$root/docker-compose.vps.yml" ]
case "$app_id:$config_id" in *[!0-9:]*|:*|*:) echo 'IDs inválidos.' >&2; exit 1;; esac

restore_echo() { stty echo 2>/dev/null || true; }
trap restore_echo EXIT INT TERM
printf 'Cole a Chave Secreta do Aplicativo Meta e pressione Enter: ' >&2
stty -echo
IFS= read -r app_secret
restore_echo
printf '\n' >&2
[ "${#app_secret}" -ge 8 ] || { echo 'Chave secreta inválida.' >&2; exit 1; }

tmp="$root/.env.meta.$$"
backup="$root/.env.before-meta.$$"
trap 'restore_echo; rm -f "$tmp"' EXIT INT TERM
cp -p "$env_file" "$backup"
awk -F= '$1 != "META_APP_ID" && $1 != "META_APP_SECRET" && $1 != "META_LOGIN_CONFIG_ID"' "$env_file" > "$tmp"
printf 'META_APP_ID=%s\nMETA_APP_SECRET=%s\nMETA_LOGIN_CONFIG_ID=%s\n' "$app_id" "$app_secret" "$config_id" >> "$tmp"
chmod 600 "$tmp"
chown --reference="$env_file" "$tmp"
mv "$tmp" "$env_file"
unset app_secret

if ! (cd "$root" && docker compose -f docker-compose.vps.yml up -d --no-build --force-recreate); then
  cp -p "$backup" "$env_file"
  (cd "$root" && docker compose -f docker-compose.vps.yml up -d --no-build --force-recreate) || true
  echo 'A reinicialização falhou; a configuração anterior foi restaurada.' >&2
  exit 1
fi
rm -f "$backup"

i=0
while [ "$i" -lt 30 ]; do
  [ "$(wget -qO- http://127.0.0.1:3040/health 2>/dev/null || true)" = '{"ok":true}' ] && break
  i=$((i + 1)); sleep 1
done
[ "$(wget -qO- http://127.0.0.1:3040/health)" = '{"ok":true}' ]
docker exec prumo-prumo-1 sh -c '[ -n "$META_APP_ID" ] && [ -n "$META_APP_SECRET" ] && [ -n "$META_LOGIN_CONFIG_ID" ]'
echo 'Meta configurada e Prumofy reiniciado com sucesso.'
