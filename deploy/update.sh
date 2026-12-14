#!/bin/bash
# 更新：先備份，再下載新版並重新啟動。
. "$(dirname "$0")/lib.sh"
# 包在函式裡：更新時這個檔案自己也會被換掉
main() {
  need_docker; need_env
  bash backup.sh
  if [ -d ../.git ]; then
    git -C .. pull --ff-only || die "程式檔有被改過，沒辦法自動更新。備份已經做好，伺服器還在跑舊版。"
  fi
  local running
  running=$(docker compose ps --status running --services)
  docker compose pull -q postgres api
  docker compose up -d postgres api
  wait_healthy
  local s
  for s in turnkey tunnel; do
    if grep -qx "$s" <<<"$running"; then docker compose pull -q "$s"; docker compose up -d "$s"; fi
  done
  say "更新好了。"
}
main "$@"; exit
