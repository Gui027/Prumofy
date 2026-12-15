#!/bin/sh
# Executa a validação isolada e promove somente uma candidata aprovada.
set -eu

archive=${1:?informe o arquivo da versão}
script_dir=${2:-$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)}

cleanup_archive() {
  rm -f "$archive"
}
trap cleanup_archive EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

stage_output=$("$script_dir/stage-vps.sh" "$archive")
printf '%s\n' "$stage_output"
stamp=$(printf '%s\n' "$stage_output" | sed -n 's/^STAMP=//p' | tail -1)
[ -n "$stamp" ]
printf '%s\n' "$stage_output" | grep -q '^RESULT=ok$'

"$script_dir/promote-vps.sh" "$stamp"
