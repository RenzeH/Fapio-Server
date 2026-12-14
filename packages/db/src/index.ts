import { PrismaPg } from '@prisma/adapter-pg'
import pg from 'pg'
import { PrismaClient } from './generated/prisma/client.js'

export { allocateTrackNumber } from './allocate.js'
export * from './generated/prisma/client.js'

/** 建立 Prisma client（Prisma 7 一律走 driver adapter） */
export function createPrisma(databaseUrl = process.env.DATABASE_URL): PrismaClient {
  if (!databaseUrl) throw new Error('DATABASE_URL 未設定')
  const adapter = new PrismaPg({ connectionString: databaseUrl, connectionTimeoutMillis: 5_000 })
  return new PrismaClient({ adapter, log: ['error'] })
}

/**
 * Turnkey 自己的資料庫（跟 fapio 同一個 PostgreSQL，另一個資料庫）。
 * 那是財政部程式的資料，我們只看不改，所以連線固定是唯讀。
 */
export function createTurnkeyDb(connectionString: string) {
  const pool = new pg.Pool({
    connectionString,
    max: 1,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 10_000,
    options: '-c default_transaction_read_only=on',
  })
  // 閒置連線被資料庫關掉時會丟 error 事件，沒人接的話整個程式會結束
  pool.on('error', (e) => console.error('[turnkey-db]', e.message))
  return {
    query: async <T>(sql: string, values: unknown[]) => (await pool.query(sql, values)).rows as T[],
    close: () => pool.end(),
  }
}
export type TurnkeyDb = ReturnType<typeof createTurnkeyDb>
