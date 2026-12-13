# fapio Platform API
# 在 GitHub Actions 建 image、推 ghcr；伺服器只 pull（絕不在伺服器上 build）。
# 打包策略：tsup 把 @fapio/* 三個 workspace 套件（含 Prisma client）全部打進 dist/server.js，
# 第三方套件由 pnpm 的 node_modules 提供；prisma CLI 留著給 entrypoint 跑 migrate deploy。
FROM node:24-alpine AS base
RUN apk add --no-cache libc6-compat openssl && corepack enable
WORKDIR /app

FROM base AS build
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc ./
COPY packages/core/package.json packages/core/
COPY packages/turnkey/package.json packages/turnkey/
COPY packages/db/package.json packages/db/
COPY apps/api/package.json apps/api/
RUN pnpm install --frozen-lockfile
COPY tsconfig.base.json ./
COPY packages ./packages
COPY apps/api ./apps/api
RUN pnpm --filter @fapio/db generate && pnpm --filter @fapio/core build && pnpm --filter @fapio/turnkey build && pnpm --filter @fapio/api build

FROM base AS runner
ENV NODE_ENV=production
# 只留 api 需要的 prod 相依（含 prisma CLI，migrate deploy 要用）
# dist 放回 apps/api 底下：pnpm 不 hoist，第三方套件在 apps/api/node_modules，Node 從檔案位置往上找才找得到
COPY --from=build /app/apps/api/dist ./apps/api/dist
COPY --from=build /app/packages/db/prisma ./prisma
COPY --from=build /app/packages/db/prisma.config.js ./prisma.config.js
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/apps/api/node_modules ./apps/api/node_modules
COPY --from=build /app/packages/db/node_modules ./packages/db/node_modules
COPY apps/api/docker-entrypoint.sh ./docker-entrypoint.sh
RUN chmod +x docker-entrypoint.sh && mkdir -p /turnkey-work && chown -R node:node /app /turnkey-work
USER node
EXPOSE 3010
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD wget -qO- http://127.0.0.1:3010/health || exit 1
ENTRYPOINT ["./docker-entrypoint.sh"]
