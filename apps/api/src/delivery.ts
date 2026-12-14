import { B2C_BUYER_IDENTIFIER } from '@fapio/core'
import type { PrismaClient } from '@fapio/db'
import { findInTurnkeyDir, writeToTurnkeyDir } from '@fapio/turnkey'
import type { Config } from './config.js'
import { KeyedLock } from './security.js'

/**
 * 把已開立的發票與折讓寫進 Turnkey 來源目錄。
 * 開立當下寫一次；沒寫成功的（狀態停在 issued）由 deliverPending 定時補寫。
 *
 * 補寫與作廢共用同一把鎖：不然補寫到一半被作廢，會把作廢掉的那張送出去。
 * 放在模組層級，因為 API 與排程各自建立 service，要共用同一把才有用。
 */
export const deliveryLock = new KeyedLock()

const dirFor = (cfg: Config, buyerTaxId: string) =>
  buyerTaxId === B2C_BUYER_IDENTIFIER ? cfg.TURNKEY_B2C_SRC_DIR : cfg.TURNKEY_B2B_SRC_DIR

/** 檔案可能上次就寫好了，只是還沒記進資料庫；有就沿用，不要同一張送兩次 */
async function write(dir: string, type: 'F0401' | 'G0401', number: string, xml: string) {
  return (
    (await findInTurnkeyDir(dir, type, number)) ?? (await writeToTurnkeyDir(dir, type, number, xml))
  )
}

/** 回傳寫好的路徑；已經寫過或已作廢就回 null。寫入失敗會丟例外。 */
export function deliverInvoice(prisma: PrismaClient, cfg: Config, number: string) {
  return deliveryLock.run(`invoice:${number}`, async () => {
    const inv = await prisma.invoice.findUnique({ where: { number } })
    if (inv?.status !== 'issued') return null
    const path = await write(dirFor(cfg, inv.buyerTaxId), 'F0401', number, inv.xml)
    await prisma.$transaction([
      prisma.invoice.update({
        where: { id: inv.id },
        data: { status: 'queued', xmlPath: path },
      }),
      prisma.transportLog.create({
        data: { invoiceId: inv.id, kind: 'xml-written', message: `已寫入 ${path}` },
      }),
    ])
    return path
  })
}

export function deliverAllowance(prisma: PrismaClient, cfg: Config, number: string) {
  return deliveryLock.run(`allowance:${number}`, async () => {
    const a = await prisma.allowance.findUnique({ where: { number } })
    if (a?.status !== 'issued') return null
    const path = await write(dirFor(cfg, a.buyerTaxId), 'G0401', number, a.xml)
    await prisma.$transaction([
      prisma.allowance.update({ where: { id: a.id }, data: { status: 'queued', xmlPath: path } }),
      prisma.transportLog.create({
        data: { allowanceId: a.id, kind: 'xml-written', message: `已寫入 ${path}` },
      }),
    ])
    return path
  })
}

/** 補寫所有停在 issued 的。單張失敗不影響其他張，下一輪再試。 */
export async function deliverPending(prisma: PrismaClient, cfg: Config) {
  const query = {
    where: { status: 'issued' as const },
    orderBy: { issuedAt: 'asc' as const },
    take: 200,
    select: { number: true },
  }
  const [invoices, allowances] = await Promise.all([
    prisma.invoice.findMany(query),
    prisma.allowance.findMany(query),
  ])
  const result = { delivered: 0, failed: 0 }
  const attempt = async (number: string, deliver: typeof deliverInvoice) => {
    try {
      if (await deliver(prisma, cfg, number)) result.delivered++
    } catch (e) {
      result.failed++
      console.error('[delivery]', number, e instanceof Error ? e.message : e)
    }
  }
  for (const { number } of invoices) await attempt(number, deliverInvoice)
  for (const { number } of allowances) await attempt(number, deliverAllowance)
  return result
}

/** 啟動時先補一次，之後每分鐘一次。上一輪還沒跑完就跳過。 */
export function startDeliveryRetry(prisma: PrismaClient, cfg: Config, everyMs = 60_000) {
  let running = false
  const tick = async () => {
    if (running) return
    running = true
    try {
      const r = await deliverPending(prisma, cfg)
      if (r.delivered || r.failed)
        console.log(`[delivery] 補寫成功 ${r.delivered} 張、失敗 ${r.failed} 張`)
    } catch (e) {
      console.error('[delivery]', e instanceof Error ? e.message : e)
    } finally {
      running = false
    }
  }
  void tick()
  const timer = setInterval(tick, everyMs)
  return () => clearInterval(timer)
}
