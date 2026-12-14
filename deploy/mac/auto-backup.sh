#!/bin/bash
# 讓 Mac 每天凌晨 4 點自動備份。取消：bash mac/auto-backup.sh off
. "$(dirname "$0")/../lib.sh"
[ "$(uname -s)" = Darwin ] || die "這支程式只給 Mac 用。Linux 請用 crontab。"
LABEL=tw.juyue.fapio.backup
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
if [ "${1:-}" = off ]; then rm -f "$PLIST"; say "已取消每日備份。"; exit 0; fi
need_env
case "$(pwd -P)/" in
  "$HOME/Documents/"*|"$HOME/Desktop/"*|"$HOME/Downloads/"*|"$HOME/Library/"*|/Volumes/*)
    die "Mac 不讓排程讀取「文件」「桌面」「下載項目」和外接硬碟。請把 fapio 資料夾移到家目錄（$HOME/fapio）再執行。" ;;
esac
LOG="$(data_dir)/backups/backup.log"
xml() { sed 's/&/\&amp;/g; s/</\&lt;/g' <<<"$1"; }
mkdir -p "$(dirname "$PLIST")"
cat > "$PLIST" <<P
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>/bin/bash</string><string>$(xml "$(pwd -P)/backup.sh")</string></array>
  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>4</integer><key>Minute</key><integer>0</integer></dict>
  <key>StandardOutPath</key><string>$(xml "$LOG")</string>
  <key>StandardErrorPath</key><string>$(xml "$LOG")</string>
</dict></plist>
P
launchctl bootstrap "gui/$(id -u)" "$PLIST"
say "設定好了，每天凌晨 4 點備份到 $(data_dir)/backups。"
echo "現在試跑一次……"
BEFORE=$(ls "$(data_dir)/backups"/fapio-*.tar.gz 2>/dev/null | wc -l)
launchctl kickstart "gui/$(id -u)/$LABEL"
for _ in $(seq 60); do
  sleep 2
  if [ "$(ls "$(data_dir)/backups"/fapio-*.tar.gz 2>/dev/null | wc -l)" -gt "$BEFORE" ]; then say "試跑成功。"; exit 0; fi
done
die "兩分鐘內沒有看到新的備份，原因在 $LOG"
