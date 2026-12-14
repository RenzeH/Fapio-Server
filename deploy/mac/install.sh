#!/bin/bash
# 在 Mac 上安裝 Fapio 伺服器：問公司資料、產生密碼、建資料夾、啟動。重複執行不會弄壞已經裝好的。
. "$(dirname "$0")/../lib.sh"
[ "$(uname -s)" = Darwin ] || die "這支程式只給 Mac 用。Linux 請看 https://fapio.juyue.tw/docs/self-host/"
need_docker
docker compose version >/dev/null 2>&1 || die "Docker 太舊，請更新 Docker Desktop。"

ask() { # ask 變數名 問題 必填(1/0)
  local v=''
  while :; do
    read -r -p "$2：" v || die "沒有輸入"
    case "$v" in
      *\'*) echo "  不能有單引號 '" ;;
      '') [ "$3" = 1 ] && echo "  這一項一定要填" || break ;;
      *) break ;;
    esac
  done
  printf -v "$1" '%s' "$v"
}

if [ -f .env ]; then
  say "已經有設定檔 .env，沿用，不重新問。"
else
  if docker volume inspect fapio_fapio_postgres_data >/dev/null 2>&1; then
    die "找到以前的資料庫，但設定檔 .env 不見了。請把原本的 .env 放回 $(pwd)（每日備份裡有一份），不要重新安裝。"
  fi
  DATA="${FAPIO_DATA:-$HOME/fapio-data}"
  say "先填公司資料，之後在 App 的「設定」也能改。"
  while :; do
    ask TAX "統一編號（8 碼）" 1
    [[ "$TAX" =~ ^[0-9]{8}$ ]] && break
    echo "  要剛好 8 個數字"
  done
  ask NAME "公司名稱" 1
  ask ADDR "公司地址（發票上要有）" 1
  ask BOSS "負責人（可以跳過）" 0
  ask MAIL "公司 Email（可以跳過）" 0
  mkdir -p "$DATA/certs" "$DATA/backups"
  chmod 700 "$DATA" "$DATA/certs" "$DATA/backups"
  umask 077
  cat > .env.new <<ENV
# 這個檔有密碼，不要傳給別人。每日備份會一起存一份。
COMPOSE_PROJECT_NAME=fapio
COMPOSE_FILE=docker-compose.yml:mac/compose.yml
FAPIO_DATA='$DATA'

POSTGRES_DB=fapio
POSTGRES_USER=fapio
POSTGRES_PASSWORD=$(openssl rand -hex 24)
TURNKEY_DB_PASSWORD=$(openssl rand -hex 12)
ADMIN_TOKEN=$(openssl rand -hex 32)

SELLER_TAX_ID=$TAX
SELLER_NAME='$NAME'
SELLER_ADDRESS='$ADDR'
SELLER_PERSON_IN_CHARGE='$BOSS'
SELLER_EMAIL='$MAIL'

# 財政部 QRCode 加密金鑰，也可以在 App 的「設定」填
QR_AES_KEY=
# 用 Cloudflare 通道讓手機連進來時才要填
TUNNEL_TOKEN=
TRUST_CLOUDFLARE=true
ENV
  mv .env.new .env
fi

say "下載並啟動，第一次大約 3 分鐘……"
docker compose pull -q postgres api
docker compose up -d postgres api
wait_healthy
say "伺服器裝好了：http://127.0.0.1:3010（只有這台 Mac 連得到）"
echo "憑證請放在：$(env_get FAPIO_DATA)/certs"
echo "下一步：bash new-key.sh 我的Mac"
