#!/bin/bash
# 用備份檔還原，同一台或換新機器都可以。
#   bash restore.sh 備份檔
#   bash restore.sh 備份檔 AB12345678   換新機器時用：備份之後還開過票的話，給最後一張的號碼
. "$(dirname "$0")/lib.sh"
need_docker
FILE="${1:-}"
[ -f "$FILE" ] || die "用法：bash restore.sh 備份檔（在 fapio-data/backups 裡，檔名是 fapio-日期-時間.tar.gz）"
LAST="${2:-}"
[ -z "$LAST" ] || [[ "$LAST" =~ ^[A-Z]{2}[0-9]{8}$ ]] || die "最後一張發票號碼的格式是兩個大寫英文加 8 個數字。"
umask 077
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
tar xzf "$FILE" -C "$TMP" || die "備份檔打不開，可能不完整。"
[ -s "$TMP/fapio.dump" ] && [ -s "$TMP/env" ] || die "這不是 Fapio 的備份檔。"

cat <<TXT

要還原：$(basename "$FILE")
  - 現在的資料會整個換成備份當時的樣子。
  - 備份之後才開的發票會從 Fapio 消失，但買方和財政部那邊還在，帳要自己補。
    那些號碼會標成已使用，不會重複開出去。
  - 換新機器時，Fapio 不知道備份之後開過哪些號碼。有開過的話請先停下來，
    改用：bash restore.sh 備份檔 最後一張發票號碼
TXT
read -r -p "確定的話請輸入 還原：" OK || true
[ "${OK:-}" = 還原 ] || die "沒有還原，什麼都沒改。"

if [ -f .env ]; then
  if docker compose ps --status running --services 2>/dev/null | grep -qx postgres; then
    say "先把現在的資料備份一份……"
    bash backup.sh
    # 備份之後用掉的號碼要留著，不然會重號
    psql_as "$(db_user)" "$(db_name)" <<<"select number from track_numbers where state <> 'unused'" > "$TMP/used"
  fi
else
  # 換新機器：密碼沿用備份的，資料位置改成這一台的
  cp "$TMP/env" .env
  if grep -q '^FAPIO_DATA=' .env; then
    D="${FAPIO_DATA:-$HOME/fapio-data}"
    grep -v '^FAPIO_DATA=' .env > .env.new; printf "FAPIO_DATA='%s'\n" "$D" >> .env.new; mv .env.new .env
  fi
fi
D=$(data_dir)
mkdir -p "$D/certs" "$D/backups"
if [ -d "$TMP/certs" ]; then cp -Rn "$TMP/certs/." "$D/certs/" 2>/dev/null || true; fi

say "停止服務、還原資料庫……"
docker compose stop api turnkey 2>/dev/null || true
docker compose up -d --wait postgres
if [ -f "$TMP/turnkey.dump" ]; then
  bash turnkey.sh >/dev/null || die "Turnkey 沒有裝成功。請先執行 bash turnkey.sh，再重新還原。"
fi
restore_db() { # 資料庫 備份 擁有者
  psql_as "$(db_user)" postgres <<SQL
drop database if exists "$1" with (force);
create database "$1" owner "$3";
SQL
  docker compose exec -T postgres pg_restore --exit-on-error -U "$(db_user)" -d "$1" < "$2"
}
restore_db "$(db_name)" "$TMP/fapio.dump" "$(db_user)"
if [ -s "$TMP/used" ]; then
  { echo "create temp table used (number text);"; echo "copy used from stdin;"; cat "$TMP/used"; printf '%s\n' '\.'
    echo "update track_numbers t set state = 'issued' from used u where t.number = u.number and t.state = 'unused';"
  } | psql_as "$(db_user)" "$(db_name)"
fi
if [ -n "$LAST" ]; then
  psql_as "$(db_user)" "$(db_name)" <<<"update track_numbers set state = 'issued' where state = 'unused' and left(number, 2) = '${LAST:0:2}' and number <= '$LAST'"
fi
if [ -f "$TMP/turnkey.dump" ]; then restore_db turnkey "$TMP/turnkey.dump" turnkey; fi
in_turnkey 'find /turnkey-work -mindepth 1 -delete; tar xzf - -C /turnkey-work; chown -R 1000:1000 /turnkey-work' < "$TMP/turnkey-work.tar.gz" 2>/dev/null
if [ -f "$TMP/turnkey-config.tar.gz" ]; then
  in_turnkey 'tar xzf - -C /opt/turnkey; chown -R 1000:1000 /opt/turnkey' < "$TMP/turnkey-config.tar.gz" 2>/dev/null
fi
docker compose up -d api
wait_healthy
say "還原好了。"
echo "Turnkey 先不啟動。打開 App 確認發票都對，再執行：docker compose up -d turnkey"
