import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from './generated/prisma/client.js'

export { allocateTrackNumber } from './allocate.js'
export * from './generated/prisma/client.js'

/** 建立 Prisma client（Prisma 7 一律走 driver adapter） */
export function createPrisma(databaseUrl = process.env.DATABASE_URL): PrismaClient {
  if (!databaseUrl) throw new Error('DATABASE_URL 未設定')
  const adapter = new PrismaPg({ connectionString: databaseUrl, connectionTimeoutMillis: 5_000 })
  return new PrismaClient({ adapter, log: ['error'] })
}
