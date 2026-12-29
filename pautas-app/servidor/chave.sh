#!/usr/bin/env bash
# Guarda a chave da API do Claude no .env, sem mostrá-la na tela nem deixá-la no histórico.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")/.."
[ -f .env ] || { echo "Rode primeiro o servidor/publicar.sh."; exit 1; }
read -rsp "Cole a chave e aperte Enter (ela não aparece): " chave; echo
[[ "$chave" =~ ^sk-ant-[A-Za-z0-9_-]+$ ]] || { echo "Isso não parece uma chave da API do Claude. Nada mudou."; exit 1; }
novo="$(umask 077; mktemp .env.XXXXXX)"
grep -v '^ANTHROPIC_API_KEY=' .env > "$novo"
printf 'ANTHROPIC_API_KEY=%s\n' "$chave" >> "$novo"
mv "$novo" .env
docker compose up -d --wait
echo "Chave guardada. Já dá para gerar pautas."
