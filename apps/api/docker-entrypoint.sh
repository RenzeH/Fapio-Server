#!/bin/sh
set -e
echo "fapio api：套用資料庫 migration…"
# prisma CLI 在 packages/db 的 node_modules；config 在 /app/prisma.config.js
if ./packages/db/node_modules/.bin/prisma migrate deploy --config ./prisma.config.js; then
  echo "資料庫結構已是最新。"
else
  echo "警告：migrate deploy 沒有完成，仍照常啟動。" >&2
fi
exec node apps/api/dist/server.js
