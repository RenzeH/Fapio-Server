import { readdir, readFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import {
  blankRanges,
  buildE0402Xml,
  computeVatReturn,
  type IncomingInvoice,
  pad8,
  parseE0501,
  parseE0502,
  parseE0503,
  parseE0504,
  periodYearMonth,
  type VatInput,
} from '@fapio/core'
import type { PrismaClient } from '@fapio/db'
import { DOWNLOAD_TYPES, downloadDir, uploadDir, writeToTurnkeyDir } from '@fapio/turnkey'
import type { Config } from './config.js'
import { InvoiceError } from './invoice-service.js'
import { KeyedLock } from './security.js'
import { getSettings } from './settings.js'

/**
 * 期末與申報相關：空白未使用字軌（E0402）、平台下載檔匯入（E0501～E0504）、401 試算。
 */

/** 期別 2026-09 → 該期的西元年月，取期首月來算民國雙月代碼 */
function periodToYearMonth(period: string): string {
  const [y, m] = period.split('-').map(Number)
  if (!y || !m) throw new InvoiceError(400, 'bad_period', `期別格式不對：${period}`)
  return periodYearMonth(y, m)
}

/** 手動按下去跟每小時自動掃的會撞在一起，排隊做才不會同一個檔匯入兩次 */
const downloadLock = new KeyedLock()

export function createPeriodService(prisma: PrismaClient, cfg: Config) {
  /**
   * 產這一期的「空白未使用字軌號碼檔」（E0402）。
   *
   * 沒用到的定義＝號碼狀態還是 unused。已開立、已上傳、已作廢的號碼都不能再用，不列進去。
   * 平台規定次期 10 日前上傳，同期重傳以後傳的為準，所以可以整期重產覆蓋。
   */
  async function buildBlankTracks(period: string, dryRun = false) {
    const settings = await getSettings(prisma, cfg)
    const segments = await prisma.trackSegment.findMany({
      where: { period },
      orderBy: [{ prefix: 'asc' }, { start: 'asc' }],
    })
    if (segments.length === 0)
      throw new InvoiceError(404, 'no_track', `${period} 這一期沒有字軌區段`)

    const yearMonth = periodToYearMonth(period)
    const files: Array<{
      track: string
      ranges: Array<{ begin: string; end: string }>
      xml: string
      path?: string
    }> = []

    // 同一個字軌可能有好幾段區間，合併成一個檔（MIG 的 Main 只有一個 InvoiceTrack）
    const byPrefix = new Map<string, typeof segments>()
    for (const seg of segments) {
      const arr = byPrefix.get(seg.prefix) ?? []
      arr.push(seg)
      byPrefix.set(seg.prefix, arr)
    }

    for (const [prefix, segs] of byPrefix) {
      const ranges: Array<{ begin: string; end: string }> = []
      for (const seg of segs) {
        const used = await prisma.trackNumber.findMany({
          where: { segmentId: seg.id, state: { not: 'unused' } },
          select: { number: true },
        })
        const usedNumbers = used.map((u) => Number(u.number.slice(2)))
        for (const r of blankRanges(seg.start, seg.end, usedNumbers))
          ranges.push({ begin: pad8(r.begin), end: pad8(r.end) })
      }
      if (ranges.length === 0) continue
      const xml = buildE0402Xml({
        Main: {
          HeadBan: settings.sellerTaxId,
          BranchBan: settings.sellerTaxId,
          InvoiceType: '07',
          YearMonth: yearMonth,
          InvoiceTrack: prefix,
        },
        Details: ranges.map((r) => ({ InvoiceBeginNo: r.begin, InvoiceEndNo: r.end })),
      })
      const entry: (typeof files)[number] = { track: prefix, ranges, xml }
      if (!dryRun)
        entry.path = await writeToTurnkeyDir(
          uploadDir(cfg.TURNKEY_WORK_DIR, 'E0402'),
          'E0402',
          `${prefix}_${yearMonth}`,
          xml,
        )
      files.push(entry)
    }

    const total = files.reduce(
      (s, f) => s + f.ranges.reduce((a, r) => a + (Number(r.end) - Number(r.begin) + 1), 0),
      0,
    )
    return { period, yearMonth, dryRun, unusedCount: total, files }
  }

  /** 匯入平台配號檔（E0501）：把每一段配號變成我們的字軌區段 */
  async function importAssignedTracks(xml: string) {
    let rows: ReturnType<typeof parseE0501>
    try {
      rows = parseE0501(xml)
    } catch (e) {
      throw new InvoiceError(400, 'invalid_file', e instanceof Error ? e.message : '檔案格式不對')
    }
    if (rows.length === 0) throw new InvoiceError(400, 'empty_file', '這個檔案裡沒有配號資料')
    const results: Array<{ track: string; period: string; count: number; skipped?: string }> = []
    for (const r of rows) {
      // 民國雙月代碼 11510 → 期首月 2026-09
      const roc = Number(r.yearMonth.slice(0, 3))
      const evenMonth = Number(r.yearMonth.slice(3))
      const period = `${roc + 1911}-${String(evenMonth - 1).padStart(2, '0')}`
      const exists = await prisma.trackSegment.findFirst({
        where: { prefix: r.track, start: r.beginNo, period },
      })
      if (exists) {
        results.push({ track: r.track, period, count: 0, skipped: '已經匯入過' })
        continue
      }
      const numbers: string[] = []
      for (let n = r.beginNo; n <= r.endNo; n++) numbers.push(`${r.track}${pad8(n)}`)
      const seg = await prisma.trackSegment.create({
        data: {
          period,
          prefix: r.track,
          start: r.beginNo,
          end: r.endNo,
          source: 'platform-file',
        },
      })
      await prisma.trackNumber.createMany({
        data: numbers.map((n) => ({ segmentId: seg.id, period, number: n })),
        skipDuplicates: true,
      })
      results.push({ track: r.track, period, count: numbers.length })
    }
    return results
  }

  /** 進項發票／折讓／中獎清冊寫進資料庫（同一張重複匯入就跳過） */
  async function importIncomingInvoices(list: IncomingInvoice[]) {
    let added = 0
    for (const inv of list) {
      const period = invoicePeriodOf(inv.invoiceDate)
      const existing = await prisma.incomingInvoice.findUnique({
        where: { invoiceNumber: inv.invoiceNumber },
      })
      if (existing) continue
      await prisma.incomingInvoice.create({
        data: {
          invoiceNumber: inv.invoiceNumber,
          invoiceDate: inv.invoiceDate,
          invoiceTime: inv.invoiceTime ?? null,
          period,
          currentStatus: inv.currentStatus,
          sellerId: inv.sellerId,
          sellerName: inv.sellerName ?? null,
          buyerId: inv.buyerId,
          taxType: inv.taxType,
          salesAmount: inv.salesAmount,
          freeTaxAmount: inv.freeTaxSalesAmount,
          zeroTaxAmount: inv.zeroTaxSalesAmount,
          taxAmount: inv.taxAmount,
          totalAmount: inv.totalAmount,
          items: {
            create: inv.items.map((i) => ({
              seq: i.seq,
              description: i.description,
              quantity: i.quantity,
              unit: i.unit ?? null,
              unitPrice: i.unitPrice,
              amount: i.amount,
            })),
          },
        },
      })
      added++
    }
    return added
  }

  /** YYYYMMDD → 期別（期首月），例如 20260910 → 2026-09 */
  function invoicePeriodOf(date: string): string {
    const y = Number(date.slice(0, 4))
    const m = Number(date.slice(4, 6))
    const first = m % 2 === 1 ? m : m - 1
    return `${y}-${String(first).padStart(2, '0')}`
  }

  /**
   * 掃 Turnkey 解開的平台檔（Unpack/BAK/E050x/日期/小時），把 E0501～E0504 吃進資料庫，
   * 處理完的檔案改名加 `.done`。重複讀到同一個檔也不會重複匯入。
   */
  const syncDownloads = () => downloadLock.run('downloads', syncDownloadsOnce)

  async function syncDownloadsOnce() {
    const summary = { tracks: 0, invoices: 0, allowances: 0, prizes: 0, files: 0, skipped: 0 }
    const found: Array<{ type: (typeof DOWNLOAD_TYPES)[number]; full: string; name: string }> = []
    for (const type of DOWNLOAD_TYPES) {
      const entries = await readdir(downloadDir(cfg.TURNKEY_WORK_DIR, type), {
        recursive: true,
        withFileTypes: true,
      }).catch(() => [])
      for (const e of entries)
        if (e.isFile() && !e.name.endsWith('.done') && !e.name.startsWith('.'))
          found.push({ type, full: join(e.parentPath, e.name), name: e.name })
    }
    for (const { type, full, name } of found) {
      let xml: string
      try {
        xml = await readFile(full, 'utf8')
      } catch {
        continue
      }
      try {
        if (type === 'E0501') {
          const r = await importAssignedTracks(xml)
          summary.tracks += r.reduce((s, x) => s + x.count, 0)
        } else if (type === 'E0502') {
          summary.invoices += await importIncomingInvoices(parseE0502(xml))
        } else if (type === 'E0503') {
          for (const a of parseE0503(xml)) {
            const exists = await prisma.incomingAllowance.findUnique({
              where: { allowanceNumber: a.allowanceNumber },
            })
            if (exists) continue
            await prisma.incomingAllowance.create({
              data: {
                allowanceNumber: a.allowanceNumber,
                allowanceDate: a.allowanceDate,
                period: invoicePeriodOf(a.allowanceDate),
                currentStatus: a.currentStatus,
                sellerId: a.sellerId,
                buyerId: a.buyerId,
                totalAmount: a.totalAmount,
                taxAmount: a.taxAmount,
              },
            })
            summary.allowances++
          }
        } else if (type === 'E0504') {
          const list = parseE0504(xml)
          for (const p of list?.prizes ?? []) {
            const exists = await prisma.prize.findUnique({
              where: {
                invoiceNumber_prizeType: {
                  invoiceNumber: p.invoiceNumber,
                  prizeType: p.prizeType,
                },
              },
            })
            if (exists) continue
            await prisma.prize.create({
              data: {
                invoiceNumber: p.invoiceNumber,
                yearMonth: list?.yearMonth ?? '',
                invoiceDate: p.invoiceDate,
                buyerId: p.buyerId,
                totalAmount: p.totalAmount,
                prizeType: p.prizeType,
                prizeAmount: p.prizeAmount,
                carrierType: p.carrierType ?? null,
                carrierId1: p.carrierId1 ?? null,
                depositMark: p.depositMark ?? null,
              },
            })
            summary.prizes++
          }
        }
        summary.files++
        await rename(full, `${full}.done`).catch(() => {})
      } catch (e) {
        console.error('[downloads]', name, e instanceof Error ? e.message : e)
      }
    }
    return summary
  }

  /**
   * 401 試算。銷項來自我們自己的資料庫，進項來自平台下載的檔，
   * 拿不到的（上期留抵、非電子發票的進項憑證）由使用者填在 VatPeriod。
   */
  async function vatReturn(period: string) {
    const [invoices, allowances, incoming, incomingAllowances, manual] = await Promise.all([
      prisma.invoice.findMany({ where: { period, status: { not: 'voided' } } }),
      prisma.allowance.findMany({ where: { period, status: { not: 'voided' } } }),
      prisma.incomingInvoice.findMany({ where: { period } }),
      prisma.incomingAllowance.findMany({ where: { period } }),
      prisma.vatPeriod.findUnique({ where: { period } }),
    ])

    const sales = { taxable: 0, taxableTax: 0, zeroRate: 0, exempt: 0 }
    for (const inv of invoices) {
      sales.taxable += inv.salesAmount
      sales.taxableTax += inv.taxAmount
      sales.zeroRate += inv.zeroTaxAmount
      sales.exempt += inv.freeTaxAmount
    }
    const salesAllowance = { taxable: 0, taxableTax: 0, zeroRate: 0, exempt: 0 }
    for (const a of allowances) {
      salesAllowance.taxable += a.totalAmount
      salesAllowance.taxableTax += a.taxAmount
    }

    const purchases = {
      deductible: manual?.otherPurchase ?? 0,
      deductibleTax: manual?.otherPurchaseTax ?? 0,
      nonDeductible: manual?.nonDeductible ?? 0,
    }
    for (const inv of incoming) {
      if (!inv.deductible) {
        purchases.nonDeductible += inv.salesAmount
        continue
      }
      purchases.deductible += inv.salesAmount
      purchases.deductibleTax += inv.taxAmount
    }
    const purchaseAllowance = { deductible: 0, deductibleTax: 0 }
    for (const a of incomingAllowances) {
      purchaseAllowance.deductible += a.totalAmount
      purchaseAllowance.deductibleTax += a.taxAmount
    }

    const input: VatInput = {
      period,
      sales,
      salesAllowance,
      purchases,
      purchaseAllowance,
      previousCredit: manual?.previousCredit ?? 0,
    }
    const result = computeVatReturn(input)
    return {
      ...result,
      yearMonth: periodToYearMonth(period),
      counts: {
        salesInvoices: invoices.length,
        salesAllowances: allowances.length,
        purchaseInvoices: incoming.length,
        purchaseAllowances: incomingAllowances.length,
      },
      manual: {
        previousCredit: manual?.previousCredit ?? 0,
        otherPurchase: manual?.otherPurchase ?? 0,
        otherPurchaseTax: manual?.otherPurchaseTax ?? 0,
        nonDeductible: manual?.nonDeductible ?? 0,
        note: manual?.note ?? null,
        /** 沒填過就提醒：這些數字我們拿不到，一定要人確認 */
        filled: manual !== null,
      },
      /** 產生媒體申報檔（TET_U／TXT）還沒做，原因見 docs */
      mediaFile: null as null,
    }
  }

  return {
    buildBlankTracks,
    importAssignedTracks,
    syncDownloads,
    vatReturn,
    invoicePeriodOf,
  }
}

/** 每小時自動匯入一次平台送來的檔（配號、進項、中獎） */
export function startDownloadSync(prisma: PrismaClient, cfg: Config, everyMs = 3_600_000) {
  const periods = createPeriodService(prisma, cfg)
  const tick = () =>
    periods
      .syncDownloads()
      .then((r) => {
        if (r.files) console.log(`[downloads] 匯入 ${r.files} 個平台檔`)
      })
      .catch((e) => console.error('[downloads]', e instanceof Error ? e.message : e))
  void tick()
  const timer = setInterval(tick, everyMs)
  return () => clearInterval(timer)
}
