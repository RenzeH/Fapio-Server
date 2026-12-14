import { access, readdir, statfs } from 'node:fs/promises'
import type { PrismaClient } from '@fapio/db'
import { UPLOAD_TYPES, uploadDir } from '@fapio/turnkey'
import type { Config } from './config.js'

/**
 * 伺服器狀態的四塊資料。全部都要「壞掉也不能讓端點掛掉」——
 * 這是給 App 顯示的資訊，任何一塊拿不到就回 null，不要整個 500。
 */

export async function databaseSize(prisma: PrismaClient) {
  try {
    const rows = await prisma.$queryRaw<{ bytes: bigint }[]>`
      SELECT pg_database_size(current_database()) AS bytes`
    const bytes = Number(rows[0]?.bytes ?? 0)
    const tables = await prisma.$queryRaw<{ name: string; bytes: bigint }[]>`
      SELECT relname AS name, pg_total_relation_size(c.oid) AS bytes
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r'
      ORDER BY pg_total_relation_size(c.oid) DESC LIMIT 5`
    return {
      bytes,
      biggestTables: tables.map((t) => ({ name: t.name, bytes: Number(t.bytes) })),
    }
  } catch {
    return null
  }
}

/** 資料所在磁碟的容量。用 Turnkey 工作目錄量，那跟資料庫在同一顆碟。 */
export async function diskUsage(path: string) {
  try {
    const s = await statfs(path)
    const total = Number(s.blocks) * Number(s.bsize)
    const free = Number(s.bavail) * Number(s.bsize)
    return { totalBytes: total, freeBytes: free, usedBytes: total - free }
  } catch {
    return null
  }
}

/** 來源目錄裡還積著幾個 XML —— 這個數字一直漲就代表 Turnkey 沒在跑 */
export async function pendingFiles(cfg: Config) {
  const installed = await access(cfg.TURNKEY_WORK_DIR).then(
    () => true,
    () => false,
  )
  const counts = await Promise.all(
    UPLOAD_TYPES.map(async (t) => {
      // 還沒開過票時，Turnkey 的子目錄可能還不存在，那就是 0 個
      const names = await readdir(uploadDir(cfg.TURNKEY_WORK_DIR, t)).catch(() => [] as string[])
      return names.filter((f) => f.endsWith('.xml')).length
    }),
  )
  const pending = installed ? counts.reduce((a, b) => a + b, 0) : null
  // Turnkey 3.2 起公司與消費者的發票放同一個地方；舊欄位留著給已經裝好的 App 讀
  return { pendingFiles: pending, pendingB2cFiles: pending, pendingB2bFiles: 0, installed }
}

export async function invoiceCounts(prisma: PrismaClient) {
  try {
    const rows = await prisma.invoice.groupBy({ by: ['status'], _count: { _all: true } })
    const get = (s: string) => rows.find((r) => r.status === s)?._count._all ?? 0
    const tracks = await prisma.trackNumber.count({ where: { state: 'unused' } })
    return {
      total: rows.reduce((n, r) => n + r._count._all, 0),
      issued: get('issued'),
      queued: get('queued'),
      uploaded: get('uploaded'),
      failed: get('failed'),
      voided: get('voided'),
      unusedTrackNumbers: tracks,
    }
  } catch {
    return null
  }
}
