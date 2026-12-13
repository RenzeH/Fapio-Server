import type { PrismaClient } from './generated/prisma/client.js'

/**
 * 從指定期別取下一個未用號碼，原子性由 Postgres 保證：
 * SELECT ... FOR UPDATE SKIP LOCKED 讓同時開票的兩個請求不會拿到同一號。
 * 回傳 null 代表字軌用完。
 */
export async function allocateTrackNumber(
  prisma: PrismaClient,
  period: string,
): Promise<{ id: string; number: string } | null> {
  const rows = await prisma.$queryRaw<{ id: string; number: string }[]>`
    UPDATE track_numbers SET state = 'allocated', "updatedAt" = now()
    WHERE id = (
      SELECT id FROM track_numbers
      WHERE period = ${period} AND state = 'unused'
      ORDER BY number
      LIMIT 1
      FOR UPDATE SKIP LOCKED
    )
    RETURNING id, number`
  return rows[0] ?? null
}
