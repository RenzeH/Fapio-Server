#!/bin/bash
# 財政部 Turnkey 容器進入點。
# Turnkey 本體不在 image 裡（要登入大平台才能下載、且會自動更新），
# 而是掛在 /opt/turnkey 這個 volume。這支腳本只做三件事：
#   1. 確認安裝包已解壓到 /opt/turnkey
#   2. Turnkey 的啟動腳本會找 ./jre，把它指到容器內建的 OpenJDK 17
#   3. 執行指定命令（預設：背景排程 run_start.sh，然後跟著 log 讓容器不結束）
set -euo pipefail
cd /opt/turnkey
if ! ls run_cmd.sh run_start.sh >/dev/null 2>&1; then
  echo "[fapio] /opt/turnkey 裡沒有 Turnkey（找不到 run_cmd.sh）。"
  echo "[fapio] 請先在 deploy 資料夾執行：bash turnkey.sh"
  exit 1
fi
if [ ! -e jre ]; then ln -s "$JAVA_HOME" jre; fi
chmod +x ./*.sh 2>/dev/null || true
if [ "${1:-}" = "schedule" ]; then
  ./run_start.sh
  # run_start.sh 失敗（最常見是還沒設定資料庫、或來源 IP 還沒向平台開通）時，
  # 不要用 tail 假裝容器還活著 —— 2026-09-24 就有一個這樣的空殼跑了 10 天，
  # `docker ps` 看起來正常，其實 Java 早就退出了。
  sleep 5
  if ! grep -lsa TurnkeyCmd /proc/*/cmdline >/dev/null 2>&1; then
    echo "[fapio] Turnkey 沒有起來。先進文字模式把資料庫與環境設定做完："
    echo "[fapio]   docker compose run --rm turnkey ./run_cmd.sh   （帳密預設 ADMIN/ADMIN）"
    tail -q -n 30 log/Turnkey.log ./null/-SYS.log 2>/dev/null || true
    exit 1
  fi
  echo "[fapio] Turnkey 排程已在背景啟動，跟著 log 檔："
  # 沒有設定記錄檔名稱時，Turnkey 3.2 會寫到名叫 null 的資料夾，兩邊都看
  mkdir -p log null
  touch log/Turnkey.log null/-SYS.log
  exec tail -q -n 20 -F log/Turnkey.log ./null/-SYS.log
fi
exec "$@"
