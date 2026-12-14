import { createPrisma } from '@fapio/db'
import { serve } from '@hono/node-server'
import { createApp } from './app.js'
import { loadConfig } from './config.js'
import { startDeliveryRetry } from './delivery.js'
import { startResultSync } from './result-sync.js'

const cfg = loadConfig()
const prisma = createPrisma(cfg.DATABASE_URL)
const app = createApp(prisma, cfg)
if (cfg.TURNKEY_PROCESS_RESULT_DIR) startResultSync(prisma, cfg.TURNKEY_PROCESS_RESULT_DIR)
startDeliveryRetry(prisma, cfg)

serve({ fetch: app.fetch, port: cfg.PORT }, (info) => {
  console.log(
    `fapio api listening on :${info.port}（賣方 ${cfg.SELLER_TAX_ID} ${cfg.SELLER_NAME}）`,
  )
})
