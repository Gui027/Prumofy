#!/bin/sh
# Prepara e valida uma versão candidata sem trocar a produção.
set -eu

archive=${1:-/root/prumo-release.tgz}
[ -f "$archive" ]
[ -d /opt/prumo ]
[ -f /opt/prumo/.env ]

stamp=$(date +%Y%m%d%H%M%S)
backup="/root/prumo-backups/$stamp"
release="/opt/prumo-releases/$stamp"
stage_container="prumo-stage-$stamp"
stage_volume="prumo_stage_$stamp"
validated=0

cleanup_failed_stage() {
  [ "$validated" -eq 1 ] && return 0
  docker rm -f "$stage_container" >/dev/null 2>&1 || true
  docker volume rm "$stage_volume" >/dev/null 2>&1 || true
}
trap cleanup_failed_stage EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

mkdir -p "$backup" "$release"
# Os documentos informam retenção de até 14 dias para cópias de segurança.
find /root/prumo-backups -mindepth 1 -maxdepth 1 -type d -mtime +13 -exec rm -rf -- {} +
tar czf "$backup/code.tgz" -C /opt prumo
docker image inspect prumo:prod >/dev/null
docker tag prumo:prod "prumo:rollback-$stamp"
docker run --rm -v prumo_prumo_data:/source:ro -v "$backup":/backup alpine sh -c 'cd /source && tar czf /backup/data.tgz .'

tar xzf "$archive" -C "$release"
cp /opt/prumo/.env "$release/.env"
set_env() {
  key=$1
  value=$2
  if grep -q "^${key}=" "$release/.env"; then
    sed -i "s|^${key}=.*|${key}=${value}|" "$release/.env"
  else
    printf '%s=%s\n' "$key" "$value" >> "$release/.env"
  fi
}
set_env OWNER_LOGIN admin
set_env SIGNUP_OPEN 1
set_env LEGAL_READY 1
set_env TRUST_PROXY 1
set_env DOMAIN prumofy.shop
set_env PUBLIC_URL https://prumofy.shop
chmod 600 "$release/.env"

docker build -t "prumo:candidate-$stamp" "$release"
docker volume create "$stage_volume" >/dev/null
docker run --rm -v prumo_prumo_data:/source:ro -v "$stage_volume":/target alpine sh -c 'cd /source && tar cf - . | tar xf - -C /target'
docker run -d --name "$stage_container" --env-file "$release/.env" -v "$stage_volume":/app/data "prumo:candidate-$stamp" >/dev/null

i=0
while [ "$i" -lt 40 ]; do
  [ "$(docker exec "$stage_container" wget -qO- http://127.0.0.1:3000/health 2>/dev/null || true)" = '{"ok":true}' ] && break
  i=$((i + 1))
  sleep 1
done
[ "$(docker exec "$stage_container" wget -qO- http://127.0.0.1:3000/health 2>/dev/null || true)" = '{"ok":true}' ]
public=$(docker exec "$stage_container" wget -qO- http://127.0.0.1:3000/api/public)
case "$public" in *'"signup_open":true'*) :;; *) echo 'cadastro não abriu na versão candidata'; exit 1;; esac
login=$(docker exec "$stage_container" node --input-type=module -e \
  'const r=await fetch("http://127.0.0.1:3000/api/login",{method:"POST",headers:{"content-type":"application/json","x-prumo":"1"},body:JSON.stringify({email:process.env.OWNER_LOGIN,password:process.env.ADMIN_PASSWORD})}); console.log(await r.text())')
case "$login" in *'"admin":true'*) :;; *) echo 'login administrativo falhou'; exit 1;; esac

validated=1
trap - EXIT INT TERM
printf 'STAMP=%s\nBACKUP=%s\nRELEASE=%s\nSTAGE_CONTAINER=%s\nSTAGE_VOLUME=%s\nRESULT=ok\n' \
  "$stamp" "$backup" "$release" "$stage_container" "$stage_volume"
