#!/bin/sh
# Promove uma candidata já validada e abre o domínio no nginx.
set -eu

stamp=${1:?informe o identificador da versão}
release="/opt/prumo-releases/$stamp"
stage="prumo-stage-$stamp"
previous="/opt/prumo-before-$stamp"
failed="/opt/prumo-failed-$stamp"
switched=0

rollback() {
  status=$?
  trap - EXIT INT TERM
  [ "$status" -eq 0 ] && exit 0
  if [ "$switched" -eq 1 ]; then
    echo 'A promoção falhou; restaurando a versão anterior.' >&2
    set +e
    docker tag "prumo:rollback-$stamp" prumo:prod
    [ -d /opt/prumo ] && mv /opt/prumo "$failed"
    [ -d "$previous" ] && mv "$previous" /opt/prumo
    cd /opt/prumo && docker compose -f docker-compose.vps.yml up -d --no-build --force-recreate
    [ -f "/root/prumo-backups/$stamp/nginx.conf" ] && cp "/root/prumo-backups/$stamp/nginx.conf" /etc/nginx/sites-enabled/prumofy.conf
    nginx -t && systemctl reload nginx
  fi
  docker rm -f "$stage" >/dev/null 2>&1 || true
  docker volume rm "prumo_stage_$stamp" >/dev/null 2>&1 || true
  exit "$status"
}
trap rollback EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

[ -d "$release" ]
[ -f "$release/.env" ]
[ "$(docker exec "$stage" wget -qO- http://127.0.0.1:3000/health)" = '{"ok":true}' ]

docker tag "prumo:candidate-$stamp" prumo:prod
cp /etc/nginx/sites-enabled/prumofy.conf "/root/prumo-backups/$stamp/nginx.conf"
mv /opt/prumo "$previous"
mv "$release" /opt/prumo
switched=1
cd /opt/prumo
docker compose -f docker-compose.vps.yml up -d --no-build --force-recreate

i=0
while [ "$i" -lt 40 ]; do
  [ "$(wget -qO- http://127.0.0.1:3040/health 2>/dev/null || true)" = '{"ok":true}' ] && break
  i=$((i + 1))
  sleep 1
done
[ "$(wget -qO- http://127.0.0.1:3040/health 2>/dev/null || true)" = '{"ok":true}' ]
public=$(wget -qO- http://127.0.0.1:3040/api/public)
case "$public" in *'"signup_open":false'*) :;; *) echo 'cadastro inesperadamente aberto'; exit 1;; esac
login=$(docker exec prumo-prumo-1 node --input-type=module -e \
  'const r=await fetch("http://127.0.0.1:3000/api/login",{method:"POST",headers:{"content-type":"application/json","x-prumo":"1"},body:JSON.stringify({email:process.env.OWNER_LOGIN,password:process.env.ADMIN_PASSWORD})}); console.log(await r.text())')
case "$login" in *'"admin":true'*) :;; *) echo 'login administrativo falhou'; exit 1;; esac

cp ops/nginx.conf /etc/nginx/sites-enabled/prumofy.conf
nginx -t
systemctl reload nginx

chmod 700 ops/backup.sh
printf '17 3 * * * root /opt/prumo/ops/backup.sh >> /var/log/prumo-backup.log 2>&1\n' > /etc/cron.d/prumo-backup
chmod 644 /etc/cron.d/prumo-backup
ops/backup.sh

docker rm -f "$stage" >/dev/null
docker volume rm "prumo_stage_$stamp" >/dev/null

switched=0
trap - EXIT INT TERM
printf 'RESULT=online\nSTAMP=%s\nHEALTH=ok\nSIGNUP=closed\nLOGIN=admin-ok\n' "$stamp"
