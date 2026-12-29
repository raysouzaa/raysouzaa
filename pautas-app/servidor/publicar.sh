#!/usr/bin/env bash
# Põe o Pautas no ar, ou atualiza. Roda no servidor, dentro de pautas-app/:
#   ./servidor/publicar.sh reunioes.vyrasolutions.com.br
# Não mexe nos outros sites: confere antes, guarda cópia do Caddyfile e desfaz se a conferência falhar.
set -euo pipefail

parar() { echo "PARADO: $*" >&2; exit 1; }

# Um código de resposta por site que o Caddy atende, para comparar antes e depois.
sites() {
  local e
  for e in $(grep -oE '^[a-z0-9.-]+\.[a-z]+' "$1" | sort -u); do
    [ "$e" = "$2" ] || echo "$e $(curl -s -o /dev/null --max-time 15 -w '%{http_code}' "https://$e/" || true)"
  done
}

principal() {
  local endereco="${1:-}" proxy="${PROXY:-$HOME/apps/proxy}"
  [[ "$endereco" =~ ^[a-z0-9.-]+\.[a-z]+$ ]] || parar "diga o endereço, por exemplo: $0 reunioes.vyrasolutions.com.br"
  cd "$(dirname "$(readlink -f "$0")")/.."

  # 1. O servidor aguenta?
  local memoria disco nucleos
  memoria=$(awk '/MemAvailable/ {print int($2/1024)}' /proc/meminfo)
  disco=$(df -Pm . | awk 'NR==2 {print $4}'); nucleos=$(nproc)
  echo "Memória livre: ${memoria} MB. Disco livre: ${disco} MB. Processadores: ${nucleos}."
  if [ -z "$(docker compose ps -q app 2>/dev/null)" ]; then
    [ "$memoria" -ge 2500 ] || parar "a transcrição precisa de 2500 MB de memória livre."
  fi
  [ "$disco" -ge 10000 ] || parar "são precisos 10 GB de disco livre."
  docker network inspect proxy > /dev/null 2>&1 || parar "não achei a rede 'proxy' do Caddy."
  [ -f "$proxy/Caddyfile" ] || parar "não achei $proxy/Caddyfile."

  # 2. Senha e segredo, sorteados uma vez e nunca mostrados aqui.
  if [ ! -f .env ]; then
    local cpus=2; [ "$nucleos" -ge 3 ] || cpus=1
    (umask 077; {
      echo "APP_SENHA=$(openssl rand -hex 8)"
      echo "SESSAO_SEGREDO=$(openssl rand -hex 32)"
      echo "ANTHROPIC_API_KEY="
      echo "CPUS=$cpus"
    } > .env)
    echo "Criei o .env. Para ver a senha do app: grep APP_SENHA $PWD/.env"
  fi

  # 3. App
  docker compose build --quiet
  docker compose up -d --wait --wait-timeout 180
  (cd "$proxy" && docker compose exec -T caddy wget -qO- http://pautas-app:8000/api/saude) | grep -q '"ok": true' \
    || parar "o app subiu, mas o Caddy não o alcança."
  echo "App no ar por dentro."

  # 4. Endereço. Só depois que o DNS apontar para cá, senão o HTTPS não sai.
  local aponta aqui
  aponta="$(getent ahostsv4 "$endereco" | awk 'NR==1 {print $1}' || true)"
  aqui="$(hostname -I)"
  if [[ " $aqui " != *" ${aponta:-nenhum} "* ]]; then
    echo "FALTA O DNS: $endereco $([ -n "$aponta" ] && echo "aponta para $aponta, e não para cá" || echo "ainda não existe")."
    echo "O app já está no ar por dentro e o Caddy não foi mexido. Crie o registro A e rode este comando de novo."
    return 0
  fi

  local antes depois
  antes="$(sites "$proxy/Caddyfile" "$endereco")"
  if grep -qF "$endereco {" "$proxy/Caddyfile"; then
    echo "O Caddy já conhece $endereco."
  else
    local copia="$proxy/Caddyfile.antes-pautas-$(date +%Y%m%d%H%M%S)"
    cp -p "$proxy/Caddyfile" "$copia"
    # ">>" e "cat >" mantêm o mesmo arquivo, que é o que o contêiner do Caddy enxerga.
    printf '\n%s {\n\tencode gzip\n\treverse_proxy pautas-app:8000\n}\n' "$endereco" >> "$proxy/Caddyfile"
    if ! (cd "$proxy" && docker compose exec -T caddy caddy validate --config /etc/caddy/Caddyfile > /dev/null 2>&1 \
          && docker compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile > /dev/null 2>&1); then
      cat "$copia" > "$proxy/Caddyfile"
      parar "o Caddy recusou a configuração. Voltei o Caddyfile de antes; os outros sites não mudaram."
    fi
    echo "Endereço incluído no Caddy. Cópia do anterior: $copia"
    sleep 3
    depois="$(sites "$proxy/Caddyfile" "$endereco")"
    echo "Outros sites agora:"; echo "$depois"
    if [ "$antes" != "$depois" ]; then
      cat "$copia" > "$proxy/Caddyfile"
      (cd "$proxy" && docker compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile) || true
      echo "Antes:"; echo "$antes"
      parar "um dos outros sites respondeu diferente. Voltei o Caddyfile de antes."
    fi
  fi

  for _ in $(seq 20); do
    curl -fsS --max-time 5 "https://$endereco/api/saude" > /dev/null 2>&1 && { echo "Pronto: https://$endereco"; return 0; }
    sleep 3
  done
  parar "por dentro está certo, mas https://$endereco ainda não abre. Confira o registro A no DNS."
}

principal "$@"
