#!/bin/bash
# Cópia diária de todos os bancos (contas e uma por cliente) e da chave. Guarda no máximo 14 dias.
# Ao restaurar, apague de novo as contas excluídas depois da data da cópia.
set -euo pipefail
umask 077
D=${BACKUP_DIR:-/var/backups/prumo}; C=${CONTAINER:-prumo-prumo-1}
T=$(mktemp -d); trap 'rm -rf "$T"; docker exec "$C" rm -rf /app/data/.copia 2>/dev/null || true' EXIT
mkdir -p "$D"
docker exec -i "$C" node --disable-warning=ExperimentalWarning --input-type=module - <<'J'
import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
const D = '/app/data', O = D + '/.copia';
rmSync(O, { recursive: true, force: true }); mkdirSync(O + '/contas', { recursive: true, mode: 0o700 });
const list = ['contas.db', 'prumo.db', ...(existsSync(D + '/contas') ? readdirSync(D + '/contas').filter(f => /^[0-9a-f]{32}\.db$/.test(f)).map(f => 'contas/' + f) : [])];
let n = 0;
for (const f of list) {
  if (!existsSync(`${D}/${f}`)) continue; // conta excluída no meio da cópia
  const db = new DatabaseSync(`${D}/${f}`);
  db.exec('PRAGMA busy_timeout=10000'); db.exec(`VACUUM INTO '${O}/${f}'`); db.close(); n++;
}
copyFileSync(D + '/secret.key', O + '/secret.key');
console.log(`${n} banco(s) copiado(s)`);
J
docker cp -q "$C:/app/data/.copia/." "$T/"
tar czf "$D/.parcial" -C "$T" . && mv "$D/.parcial" "$D/prumo-$(date +%F).tar.gz"
find "$D" -name 'prumo-*.tar.gz' -mtime +13 -delete
