#!/bin/bash
# 安裝財政部 Turnkey：下載、放進 Docker、開一個空的資料庫給它。重複執行不會弄壞已經裝好的。
#   bash turnkey.sh                        自動下載
#   bash turnkey.sh ~/Downloads/turnkey.zip  用你自己下載的檔案
. "$(dirname "$0")/lib.sh"
need_docker; need_env
URL=https://www.einvoice.nat.gov.tw/static/ptl/ein_upload/download/5420.zip
PW=$(env_get TURNKEY_DB_PASSWORD)
[[ "$PW" =~ ^[A-Za-z0-9]{12,}$ ]] || die ".env 的 TURNKEY_DB_PASSWORD 要填 12 個以上的英文或數字。可以用 openssl rand -hex 12 產生。"
docker compose up -d --wait postgres

if has_turnkey; then
  say "Turnkey 已經裝過了，不重新安裝。"
else
  TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
  SRC="${1:-}"
  if [ -z "$SRC" ]; then
    say "從財政部電子發票整合服務平台下載 Turnkey（約 130 MB）……"
    SRC="$TMP/turnkey.zip"
    curl -fL --progress-bar -o "$SRC" "$URL" || die "下載失敗。請到平台的 Turnkey 下載頁自己下載 Linux 版，再執行：bash turnkey.sh 檔案位置"
  fi
  [ -f "$SRC" ] || die "找不到檔案 $SRC"
  PKG="$TMP/setup.tar.gz"
  case "$SRC" in
    *.tar.gz) cp "$SRC" "$PKG" ;;
    *)
      command -v unzip >/dev/null || die "缺少 unzip。Ubuntu 請執行 sudo apt install unzip"
      # zip 裡有 Big5 檔名，全部解開會出錯，只取需要的那一個
      unzip -p "$SRC" '*EINVTurnkey_setup_*.tar.gz' > "$PKG" || die "壓縮檔裡沒有 Linux 版的 EINVTurnkey_setup。請確認下載的是 Linux 版。" ;;
  esac
  gzip -t "$PKG" 2>/dev/null || die "檔案不完整，請重新下載。"
  say "安裝……"
  # 官方安裝包的 jre 是空資料夾，刪掉後由容器接上自己的 Java
  in_turnkey 'tar xzf - --strip-components=1 -C /opt/turnkey && rmdir /opt/turnkey/jre' < "$PKG"
fi
in_turnkey 'chown -R 1000:1000 /opt/turnkey /turnkey-work' </dev/null 2>/dev/null

# 只開空的資料庫。資料表一定要由 Turnkey 的選單自己建：
# 先幫它建好的話，它就不會建立預設的 ADMIN 帳號，之後沒有人登入得進去。
[ "$(psql_as "$(db_user)" postgres <<<"select 1 from pg_roles where rolname='turnkey'")" = 1 ] \
  || psql_as "$(db_user)" postgres <<<"create role turnkey login password '$PW'"
has_db turnkey || psql_as "$(db_user)" postgres <<<"create database turnkey owner turnkey"

say "Turnkey 裝好了。"
if [ "$(psql_as turnkey turnkey <<<"select to_regclass('turnkey_user_profile') is not null")" = t ]; then
  echo "它的資料庫也已經設定過。"
  exit 0
fi
cat <<TXT
接下來設定它：docker compose run --rm -it turnkey ./run_cmd.sh
「資料庫連線設定」要填的：
  種類      PostgreSQL
  主機位址  postgres
  通訊埠    5432
  資料庫    turnkey
  帳號      turnkey
TXT
if command -v pbcopy >/dev/null; then
  printf '%s' "$PW" | pbcopy
  echo "  密碼      已經複製到剪貼簿（也寫在 .env 的 TURNKEY_DB_PASSWORD）"
else
  echo "  密碼      .env 裡的 TURNKEY_DB_PASSWORD"
fi
