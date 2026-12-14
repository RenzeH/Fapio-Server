#!/bin/bash
# 看有哪些金鑰，或停用一把（手機不見、同事離職時用）。
#   bash keys.sh                     列出全部
#   bash keys.sh off fap_live_Ab-1   停用開頭是這樣的那一把
. "$(dirname "$0")/lib.sh"
need_docker; need_env
sql() { psql_as "$(db_user)" "$(db_name)" <<<"$1"; }
if [ "${1:-}" = off ]; then
  [[ "${2:-}" =~ ^[A-Za-z0-9_-]{8,}$ ]] || die "用法：bash keys.sh off 金鑰開頭（先執行 bash keys.sh 看列表）"
  ID=$(sql "select id from api_keys where prefix = '$2'")
  [ -n "$ID" ] && [ "$(wc -l <<<"$ID")" -eq 1 ] || die "找不到開頭是 $2 的金鑰。"
  curl -fsS -m 20 -K - -o /dev/null -X POST "http://127.0.0.1:3010/admin/api-keys/$ID/revoke" \
    <<<"header = \"x-admin-token: $(env_get ADMIN_TOKEN)\"" || die "停用失敗。"
  say "已停用，那台裝置馬上就不能用了。"
else
  printf '%s\n' "開頭 | 名稱 | 建立日 | 到期日 | 狀態"
  sql "select prefix || ' | ' || name || ' | ' || to_char(\"createdAt\",'YYYY-MM-DD') || ' | ' || coalesce(to_char(\"expiresAt\",'YYYY-MM-DD'),'不會到期') || ' | ' || case when \"revokedAt\" is not null then '已停用' when \"expiresAt\" < now() then '已過期' else '使用中' end from api_keys order by \"createdAt\""
fi
