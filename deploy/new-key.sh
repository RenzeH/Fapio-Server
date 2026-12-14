#!/bin/bash
# 建一把 API 金鑰給 App 用。用法：bash new-key.sh 我的Mac
. "$(dirname "$0")/lib.sh"
need_docker; need_env
NAME=$(printf '%s' "${1:-我的 Mac}" | tr -d '"\\\n')
OUT=$(curl -sS -m 20 -K - -X POST http://127.0.0.1:3010/admin/api-keys -H 'content-type: application/json' \
  -d "{\"name\":\"$NAME\",\"expiresInDays\":365,\"scopes\":[\"invoice:write\",\"invoice:read\",\"track:read\",\"track:write\",\"settings:read\",\"settings:write\"]}" \
  <<<"header = \"x-admin-token: $(env_get ADMIN_TOKEN)\"")
KEY=$(printf '%s' "$OUT" | sed -n 's/.*"key":"\([^"]*\)".*/\1/p')
[ -n "$KEY" ] || die "建立失敗：$OUT"
COPIED=''
if command -v pbcopy >/dev/null; then printf '%s' "$KEY" | pbcopy; COPIED='，已經複製到剪貼簿'; fi
say "「${NAME}」的金鑰建好了，一年內有效${COPIED}："
echo "$KEY"
echo
echo "只會顯示這一次。打開 App 的「設定」貼上金鑰；App 和伺服器在同一台 Mac 時，伺服器填 http://127.0.0.1:3010"
