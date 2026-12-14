import { taipeiDateTime } from '@fapio/core'
import { createTurnkeyDb, type PrismaClient, type TurnkeyDb } from '@fapio/db'
import {
  MESSAGE_LOG_SQL,
  type MessageLogRow,
  type MessageResult,
  readMessageLog,
} from '@fapio/turnkey'

/**
 * 把 Turnkey 記下來的結果套用到發票與折讓。
 *
 * 同一筆會重複讀到（每分鐘重看最近幾天、重新啟動時重看更久），所以套用第二次必須沒有作用：
 * 以傳輸紀錄裡「這張單＋這一筆結果」有沒有出現過來判斷。
 */
export async function applyResults(prisma: PrismaClient, results: MessageResult[]) {
  const applied = async (target: { invoiceId: string } | { allowanceId: string }, key: string) =>
    (await prisma.transportLog.findFirst({
      where: { ...target, kind: 'process-result', payload: key },
      select: { id: true },
    })) !== null

  for (const e of results) {
    const log = {
      kind: 'process-result',
      ok: e.ok,
      message: e.ok ? '大平台已接收' : `上傳失敗：${e.code ?? ''} ${e.description ?? ''}`,
      payload: e.key,
    }
    const result = e.ok
      ? { resultCode: '0', resultMessage: 'OK' }
      : { resultCode: e.code ?? null, resultMessage: e.description ?? null }
    const data = e.cancel
      ? { status: e.ok ? ('voided' as const) : ('failed' as const), ...result }
      : e.ok
        ? { status: 'uploaded' as const, uploadedAt: new Date(), ...result }
        : { status: 'failed' as const, ...result }
    // 開立的結果可能比作廢晚到：按過作廢的單，狀態只聽作廢的結果
    const guard = e.cancel ? {} : { voidedAt: null }

    if (e.kind === 'invoice') {
      const inv = await prisma.invoice.findUnique({ where: { number: e.number } })
      if (!inv || (await applied({ invoiceId: inv.id }, e.key))) continue
      await prisma.$transaction(async (tx) => {
        const { count } = await tx.invoice.updateMany({ where: { id: inv.id, ...guard }, data })
        if (count === 0 && e.ok)
          await tx.invoice.update({ where: { id: inv.id }, data: { uploadedAt: new Date() } })
        if (count > 0 && e.ok && !e.cancel)
          await tx.trackNumber.update({
            where: { id: inv.trackNumberId },
            data: { state: 'uploaded' },
          })
        await tx.transportLog.create({ data: { invoiceId: inv.id, ...log } })
      })
    } else {
      const a = await prisma.allowance.findUnique({ where: { number: e.number } })
      if (!a || (await applied({ allowanceId: a.id }, e.key))) continue
      await prisma.$transaction(async (tx) => {
        const { count } = await tx.allowance.updateMany({ where: { id: a.id, ...guard }, data })
        if (count === 0 && e.ok)
          await tx.allowance.update({ where: { id: a.id }, data: { uploadedAt: new Date() } })
        await tx.transportLog.create({ data: { allowanceId: a.id, ...log } })
      })
    }
  }
}

const PAGE = 1000
const DAY = 86_400_000

/** 讀 since 之後的結果並套用。seen 記得這次開機已經處理過的，省得每分鐘重查 */
export async function syncResults(
  prisma: PrismaClient,
  db: TurnkeyDb,
  since: Date,
  seen = new Set<string>(),
) {
  const { date } = taipeiDateTime(since)
  let cursor = ['', '', '']
  for (;;) {
    const rows = await db.query<MessageLogRow>(MESSAGE_LOG_SQL, [date, ...cursor, PAGE])
    const fresh = rows
      .map(readMessageLog)
      .filter((r): r is MessageResult => r !== null && !seen.has(r.key))
    await applyResults(prisma, fresh)
    for (const r of fresh) seen.add(r.key)
    const last = rows.at(-1)
    if (!last || rows.length < PAGE) return
    cursor = [last.message_dts, last.seqno, last.subseqno]
  }
}

/** 開機時先補看 90 天（停機期間漏掉的），之後每分鐘看最近 7 天 */
export function startResultSync(prisma: PrismaClient, databaseUrl: string, everyMs = 60_000) {
  const db = createTurnkeyDb(databaseUrl)
  let seen = new Set<string>()
  let days = 90
  let running = false
  let lastError = ''
  const tick = async () => {
    if (running) return
    running = true
    try {
      if (seen.size > 50_000) seen = new Set()
      await syncResults(prisma, db, new Date(Date.now() - days * DAY), seen)
      days = 7
      lastError = ''
    } catch (e) {
      // 3D000 沒有這個資料庫、42P01 沒有這張表：Turnkey 還沒裝，不是錯誤
      const code = (e as { code?: string }).code ?? ''
      const message =
        code === '3D000' || code === '42P01'
          ? 'Turnkey 還沒設定好，等它建立資料庫之後會自動開始讀取結果'
          : e instanceof Error
            ? e.message
            : String(e)
      if (message !== lastError) console.error('[result-sync]', message)
      lastError = message
    } finally {
      running = false
    }
  }
  void tick()
  const timer = setInterval(tick, everyMs)
  return async () => {
    clearInterval(timer)
    await db.close()
  }
}
