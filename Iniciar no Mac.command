#!/bin/sh
cd "$(dirname "$0")" || exit 1
if ! node -e "require('node:sqlite')" >/dev/null 2>&1; then
  echo "O Prumo precisa do Node.js 22.13 ou mais novo. Instale a versão LTS e abra este arquivo de novo."
  open https://nodejs.org/pt/download; exit 1
fi
echo "Prumo aberto em http://localhost:3000. Para encerrar, feche esta janela."
(sleep 2; open http://localhost:3000) &
LOCAL=1 node --disable-warning=ExperimentalWarning server.js
