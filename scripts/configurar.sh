#!/usr/bin/env bash
# Configura Telegram e/ou Mercado Livre sem que os segredos apareçam na tela.
# Uso: scripts/configurar.sh            (tudo)
#      scripts/configurar.sh telegram   (só Telegram)
#      scripts/configurar.sh ml         (só Mercado Livre)
set -euo pipefail
cd "$(dirname "$0")/.."
MODO="${1:-tudo}"
ENV=.env
[ -f "$ENV" ] || cp .env.example "$ENV"
chmod 600 "$ENV"
mkdir -p data

definir() { # definir CHAVE VALOR  (substitui a linha CHAVE= no .env)
  python3 - "$ENV" "$1" "$2" <<'PY'
import sys, re
arq, chave, valor = sys.argv[1:]
txt = open(arq).read()
linha = f"{chave}={valor}"
if re.search(rf"^{chave}=.*$", txt, flags=re.M):
    txt = re.sub(rf"^{chave}=.*$", lambda m: linha, txt, flags=re.M)
else:
    txt += f"\n{linha}\n"
open(arq, "w").write(txt)
PY
}

configurar_telegram() {
  echo "== Telegram =="
  read -rsp "Cole o token do bot (não vai aparecer na tela) e aperte Enter: " TOKEN; echo
  if ! [[ "$TOKEN" =~ ^[0-9]+:[A-Za-z0-9_-]{30,}$ ]]; then
    echo "Esse token não tem o formato esperado (números:letras). Confira no @BotFather."; exit 1
  fi
  if ! curl -fsS "https://api.telegram.org/bot${TOKEN}/getMe" >/dev/null; then
    echo "O Telegram recusou esse token. Confira no @BotFather."; exit 1
  fi
  echo "Token válido. Agora mande qualquer mensagem para o seu bot no Telegram..."
  CHAT=""
  for _ in $(seq 1 60); do
    CHAT=$(curl -fsS "https://api.telegram.org/bot${TOKEN}/getUpdates" | python3 -c '
import sys, json
r = json.load(sys.stdin).get("result", [])
ids = [ (u.get("message") or u.get("channel_post") or {}).get("chat", {}).get("id") for u in r ]
ids = [i for i in ids if i]
print(ids[-1] if ids else "")')
    [ -n "$CHAT" ] && break
    sleep 3
  done
  if [ -z "$CHAT" ]; then echo "Não vi nenhuma mensagem em 3 minutos. Rode o script de novo."; exit 1; fi
  definir TELEGRAM_BOT_TOKEN "$TOKEN"
  definir TELEGRAM_CHAT_ID "$CHAT"
  unset TOKEN
  echo "Telegram configurado."
}

configurar_ml() {
  echo "== Mercado Livre =="
  read -rp "Client ID do app do ML (Enter vazio pula): " MLID
  [ -z "$MLID" ] && { echo "Pulando o Mercado Livre."; return; }
  read -rsp "Client Secret (não vai aparecer): " MLSECRET; echo
  read -rp "Redirect URI cadastrada no app [https://localhost/callback]: " MLREDIR
  MLREDIR="${MLREDIR:-https://localhost/callback}"
  ENC=$(python3 -c 'import urllib.parse,sys; print(urllib.parse.quote(sys.argv[1], safe=""))' "$MLREDIR")
  echo
  echo "1) Abra este link no navegador em que você está logado no Mercado Livre e autorize o app:"
  echo
  echo "   https://auth.mercadolivre.com.br/authorization?response_type=code&client_id=${MLID}&redirect_uri=${ENC}"
  echo
  echo "2) Depois de autorizar, o navegador vai para um endereço que não abre. Isso é normal."
  read -rsp "3) Copie o endereço inteiro da barra do navegador e cole aqui (não vai aparecer): " MLURL; echo
  ML_ID="$MLID" ML_SECRET="$MLSECRET" ML_REDIR="$MLREDIR" ML_URL="$MLURL" python3 - data/ml-token.json <<'PY'
import os, sys, json, time, urllib.parse, urllib.request, urllib.error
url = os.environ["ML_URL"].strip()
q = urllib.parse.parse_qs(urllib.parse.urlparse(url).query)
code = (q.get("code") or [url if url.startswith("TG-") else ""])[0]
if not code:
    sys.exit("Não achei o parâmetro code=... no endereço colado. Rode de novo: scripts/configurar.sh ml")
body = urllib.parse.urlencode({
    "grant_type": "authorization_code", "client_id": os.environ["ML_ID"],
    "client_secret": os.environ["ML_SECRET"], "code": code, "redirect_uri": os.environ["ML_REDIR"],
}).encode()
req = urllib.request.Request("https://api.mercadolibre.com/oauth/token", data=body,
    headers={"accept": "application/json", "content-type": "application/x-www-form-urlencoded"})
try:
    j = json.load(urllib.request.urlopen(req, timeout=20))
except urllib.error.HTTPError as e:
    try: err = json.loads(e.read().decode())
    except Exception: err = {}
    sys.exit(f"O Mercado Livre recusou ({e.code}: {err.get('error','?')} - {err.get('message','')}). "
             "O código vale poucos minutos e só uma vez: gere outro e rode de novo.")
if "refresh_token" not in j:
    sys.exit("Autorizou, mas veio sem refresh_token. Habilite o acesso offline (offline_access) no app e repita.")
arq = sys.argv[1]
fd = os.open(arq, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
with os.fdopen(fd, "w") as f:
    json.dump({"access_token": j["access_token"], "refresh_token": j["refresh_token"],
               "expira_em": int(time.time() * 1000) + int(j.get("expires_in", 21600)) * 1000}, f)
print("Mercado Livre autorizado.")
PY
  definir ML_CLIENT_ID "$MLID"
  definir ML_CLIENT_SECRET "$MLSECRET"
  unset MLSECRET MLURL
}

case "$MODO" in
  telegram) configurar_telegram ;;
  ml) configurar_ml ;;
  tudo) configurar_telegram; echo; configurar_ml ;;
  *) echo "Uso: $0 [telegram|ml]"; exit 1 ;;
esac

echo
echo "Reiniciando o monitor com a nova configuração..."
docker compose up -d --force-recreate >/dev/null 2>&1
sleep 3
if grep -q '^TELEGRAM_BOT_TOKEN=.\+' "$ENV"; then
  docker compose exec -T monitor-precos node --no-warnings=ExperimentalWarning scripts/telegram-teste.js \
    && echo "Pronto! Confira a mensagem de teste no Telegram."
fi
docker compose logs --tail 5 monitor-precos
