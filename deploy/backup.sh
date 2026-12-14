#!/bin/bash
# 備份全部：發票資料庫、Turnkey 的資料庫與設定、還沒送出的檔案、憑證、.env。留最近 14 份。
# 備份檔裡有密碼與憑證，請放在只有你打得開的地方。
. "$(dirname "$0")/lib.sh"
KEEP=14
failed() {
  # 自動備份失敗時沒有人在看畫面，Mac 就跳通知
  if [ "${1:-}" != 0 ] && [ -z "${TERM:-}" ] && command -v osascript >/dev/null; then
    osascript -e 'display notification "請打開終端機執行 bash backup.sh 看原因" with title "Fapio 備份失敗"' || true
  fi
}
TMP=''
trap 'r=$?; [ -z "$TMP" ] || rm -rf "$TMP"; failed $r' EXIT
need_docker; need_env
umask 077
DIR="$(data_dir)/backups"
mkdir -p "$DIR"
TMP=$(mktemp -d "$DIR/.making.XXXXXX")

dump() { docker compose exec -T postgres pg_dump -Fc -U "$(db_user)" -d "$1" </dev/null > "$TMP/$2"; [ -s "$TMP/$2" ]; }
dump "$(db_name)" fapio.dump
if has_db turnkey; then dump turnkey turnkey.dump; fi
# tar 回 1 是「讀的時候檔案剛好在變」，內容仍然可用
pack() { in_turnkey "cd $1 && tar czf - $2 . || [ \$? -eq 1 ]" </dev/null 2>/dev/null > "$TMP/$3"; gzip -t "$TMP/$3"; }
pack /turnkey-work '' turnkey-work.tar.gz
if has_turnkey; then
  # 程式本身可以重新下載，只留設定
  pack /opt/turnkey '--exclude=./modules --exclude=./lib --exclude=./h2engine --exclude=./log --exclude=./null --exclude=./jre' turnkey-config.tar.gz
fi
if [ -d "$(data_dir)/certs" ]; then cp -R "$(data_dir)/certs" "$TMP/certs"; fi
cp .env "$TMP/env"

FILE="$DIR/fapio-$(date +%Y%m%d-%H%M%S).tar.gz"
tar czf "$FILE.part" -C "$TMP" . && mv "$FILE.part" "$FILE"
# 刪掉太舊的
ls -t "$DIR"/fapio-*.tar.gz | tail -n +$((KEEP + 1)) | while IFS= read -r f; do rm -f "$f"; done
say "備份好了：${FILE}（$(du -h "$FILE" | cut -f1 | tr -d ' ')）"
