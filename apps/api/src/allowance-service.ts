import { unlink } from 'node:fs/promises'
import {
  B2C_BUYER_IDENTIFIER,
  buildG0401Xml,
  buildG0501Xml,
  type G0401Input,
  invoicePeriod,
  taipeiDateTime,
} from '@fapio/core'
import type { PrismaClient } from '@fapio/db'
import { writeToTurnkeyDir } from '@fapio/turnkey'
import { z } from 'zod'
import type { Config } from './config.js'
import { deliverAllowance, deliveryLock } from './delivery.js'
import { InvoiceError } from './invoice-service.js'
import { hasControlChars, KeyedLock } from './security.js'
import { getSettings } from './settings.js'

/**
 * 折讓證明單（MIG 4.1 G0401／G0501）。
 *
 * 跟作廢的差別：作廢是「這張發票不算數」，只能作廢本期；
 * 折讓是「這張發票的金額要退一部分或全部」，跨期也能做，而且原發票照樣成立。
 *
 * 金額一律以**未稅**為準（MIG 的 Amount 是不含稅之進貨額），
 * 呼叫端可以改給含稅總額，由這裡反推。
 */

const itemSchema = z
  .object({
    /** 原發票號碼 */
    invoiceNumber: z.string().regex(/^[A-Z]{2}\d{8}$/, '發票號碼格式：2 英文字母 + 8 數字'),
    /** 原發票明細的排列序號；有給就沿用那一列的品名與單價 */
    seq: z.number().int().positive().optional(),
    description: z
      .string()
      .min(1)
      .max(500)
      .refine((s) => !hasControlChars(s), '不可含控制字元')
      .optional(),
    quantity: z.number().positive().max(999_999).optional(),
    unit: z.string().max(6).optional(),
    unitPrice: z.number().nonnegative().max(99_999_999).optional(),
    /** 不含稅之進貨額（整數）。跟 totalIncludingTax 二擇一 */
    amount: z.number().int().nonnegative().optional(),
    /** 含稅總額；給這個就由伺服器反推未稅與稅額 */
    totalIncludingTax: z.number().int().nonnegative().optional(),
  })
  .refine(
    (v) => v.amount !== undefined || v.totalIncludingTax !== undefined || v.seq !== undefined,
    '每一列要給 amount、totalIncludingTax 或原明細 seq 其中之一',
  )

export const createAllowanceSchema = z.object({
  /** 折讓證明單日期 YYYYMMDD，預設今天（台北時間） */
  allowanceDate: z
    .string()
    .regex(/^\d{8}$/)
    .optional(),
  /**
   * 買方名稱。預設沿用原發票，B2C 的原發票沒有名字，
   * 但 MIG 的 Buyer/Name 是必填，所以退而填「消費者」。要寫真名就帶這個欄位。
   */
  buyerName: z
    .string()
    .max(60)
    .refine((s) => !hasControlChars(s), '不可含控制字元')
    .optional(),
  items: z.array(itemSchema).min(1).max(9999),
})
export type CreateAllowanceInput = z.infer<typeof createAllowanceSchema>

/** 應稅才有 5%，零稅率與免稅都是 0 */
function taxOf(amount: number, taxType: string): number {
  return taxType === '1' ? Math.round(amount * 0.05) : 0
}

/** 含稅反推未稅（四捨五入），零稅率與免稅就是原數 */
function exTax(total: number, taxType: string): number {
  return taxType === '1' ? Math.round(total / 1.05) : total
}

export function createAllowanceService(prisma: PrismaClient, cfg: Config) {
  /**
   * 折讓單號：賣方統編後 4 碼 ＋ YYYYMMDD ＋ 4 碼流水 = 16 碼（MIG 上限）。
   * 規格要求跨年不得重複，所以帶日期再加當日流水，配上資料庫 unique index 當最後一道牆。
   */
  async function nextNumber(sellerTaxId: string, date: string): Promise<string> {
    const prefix = `${sellerTaxId.slice(-4)}${date}`
    const last = await prisma.allowance.findFirst({
      where: { number: { startsWith: prefix } },
      orderBy: { number: 'desc' },
      select: { number: true },
    })
    const serial = last ? Number(last.number.slice(prefix.length)) + 1 : 1
    if (serial > 9999) throw new InvoiceError(409, 'serial_exhausted', '今天的折讓單號已用完')
    return `${prefix}${String(serial).padStart(4, '0')}`
  }

  /** 上限檢查與寫入要排隊，否則同時開兩張會一起通過、超過原發票金額 */
  const lock = new KeyedLock()
  const create = (...args: Parameters<typeof createOne>) =>
    lock.run('allowance', () => createOne(...args))

  async function createOne(
    input: CreateAllowanceInput,
    keyId: string | null = null,
    now = new Date(),
    idem: { apiKeyId: string; key: string; requestHash: string } | null = null,
  ) {
    const { date } = taipeiDateTime(now)
    const allowanceDate = input.allowanceDate ?? date
    const settings = await getSettings(prisma, cfg)

    // 1. 把用到的原發票一次撈齊（含明細與已經折讓過的金額）
    const numbers = [...new Set(input.items.map((i) => i.invoiceNumber))]
    const invoices = await prisma.invoice.findMany({
      where: { number: { in: numbers } },
      include: { items: true },
    })
    const byNumber = new Map(invoices.map((inv) => [inv.number, inv]))
    for (const n of numbers) {
      const inv = byNumber.get(n)
      if (!inv) throw new InvoiceError(404, 'invoice_not_found', `找不到發票 ${n}`)
      if (inv.status === 'voided')
        throw new InvoiceError(409, 'invoice_voided', `發票 ${n} 已作廢，不能再折讓`)
      if (inv.invoiceDate > allowanceDate)
        throw new InvoiceError(400, 'date_before_invoice', `折讓日期不能早於發票 ${n} 的開立日期`)
    }

    // 折讓單的買方必須是同一個人（一張折讓單只對一個買方）
    const buyerIds = new Set(invoices.map((i) => i.buyerTaxId))
    if (buyerIds.size > 1)
      throw new InvoiceError(400, 'buyer_mismatch', '一張折讓證明單只能對同一個買方')
    const base = invoices[0]
    if (!base) throw new InvoiceError(400, 'no_invoice', '至少要指定一張原發票')
    const buyerName =
      input.buyerName?.trim() ||
      base.buyerName.trim() ||
      (base.buyerTaxId === B2C_BUYER_IDENTIFIER ? '消費者' : base.buyerTaxId)

    // 2. 把每一列補成 MIG 要的完整明細
    const details: G0401Input['Details'] = []
    const perInvoice = new Map<string, number>()
    input.items.forEach((it, idx) => {
      const inv = byNumber.get(it.invoiceNumber)
      if (!inv) return
      const src = it.seq ? inv.items.find((x) => x.seq === it.seq) : undefined
      if (it.seq && !src)
        throw new InvoiceError(404, 'item_not_found', `發票 ${inv.number} 沒有第 ${it.seq} 列明細`)

      const taxType = inv.taxType
      const description = it.description ?? src?.description
      if (!description)
        throw new InvoiceError(400, 'missing_description', '沒有品名，也沒有指定原明細的 seq')
      const quantity = it.quantity ?? (src ? Number(src.quantity) : 1)
      const unitPrice = it.unitPrice ?? (src ? Number(src.unitPrice) : undefined)

      // 未稅金額：直接給 > 含稅反推 > 原明細金額反推 > 數量×單價
      let amount = it.amount
      if (amount === undefined && it.totalIncludingTax !== undefined)
        amount = exTax(it.totalIncludingTax, taxType)
      if (amount === undefined && src) amount = exTax(src.amount, taxType)
      if (amount === undefined && unitPrice !== undefined) amount = Math.round(quantity * unitPrice)
      if (amount === undefined)
        throw new InvoiceError(400, 'missing_amount', '沒有金額，也算不出來')
      if (amount <= 0) throw new InvoiceError(400, 'invalid_amount', '折讓金額要大於 0')

      perInvoice.set(inv.number, (perInvoice.get(inv.number) ?? 0) + amount)
      details.push({
        OriginalInvoiceDate: inv.invoiceDate,
        OriginalInvoiceNumber: inv.number,
        ...(it.seq ? { OriginalSequenceNumber: String(it.seq) } : {}),
        OriginalDescription: description,
        Quantity: quantity,
        ...((it.unit ?? src?.unit) ? { Unit: (it.unit ?? src?.unit) as string } : {}),
        UnitPrice: unitPrice ?? amount / quantity,
        Amount: amount,
        Tax: taxOf(amount, taxType),
        AllowanceSequenceNumber: idx + 1,
        TaxType: taxType as '1' | '2' | '3',
      })
    })

    // 3. 累計折讓不可超過原發票的未稅銷售額（含這次與以前開過的）
    for (const [number, add] of perInvoice) {
      const inv = byNumber.get(number)
      if (!inv) continue
      const before = await prisma.allowanceItem.aggregate({
        where: {
          originalInvoiceNumber: number,
          allowance: { status: { not: 'voided' } },
        },
        _sum: { amount: true },
      })
      const used = before._sum.amount ?? 0
      const cap = inv.salesAmount + inv.freeTaxAmount + inv.zeroTaxAmount
      if (used + add > cap)
        throw new InvoiceError(
          409,
          'exceeds_invoice',
          `發票 ${number} 可折讓上限 ${cap} 元（未稅），已折讓 ${used} 元，這次 ${add} 元會超過`,
        )
    }

    const totalAmount = details.reduce((s, d) => s + d.Amount, 0)
    const taxAmount = details.reduce((s, d) => s + d.Tax, 0)

    // 4. 配號並產 XML。單號撞到就重試（unique index 是最後一道牆）
    let created: Awaited<ReturnType<typeof prisma.allowance.create>> | null = null
    let xml = ''
    for (let attempt = 0; attempt < 3 && !created; attempt++) {
      const number = await nextNumber(settings.sellerTaxId, allowanceDate)
      const payload: G0401Input = {
        Main: {
          AllowanceNumber: number,
          AllowanceDate: allowanceDate,
          Seller: {
            Identifier: settings.sellerTaxId,
            Name: settings.sellerName,
            // MIG 註明折讓證明單的賣方地址必填
            Address: settings.sellerAddress ?? '',
          },
          Buyer: { Identifier: base.buyerTaxId, Name: buyerName },
        },
        Details: details,
        Amount: { TaxAmount: taxAmount, TotalAmount: totalAmount },
      }
      try {
        xml = buildG0401Xml(payload)
      } catch (e) {
        throw new InvoiceError(400, 'invalid_allowance', e instanceof Error ? e.message : String(e))
      }
      try {
        const createAllowance = prisma.allowance.create({
          data: {
            number,
            allowanceDate,
            period: invoicePeriod(now),
            buyerTaxId: base.buyerTaxId,
            buyerName,
            buyerEmail: base.buyerEmail,
            totalAmount,
            taxAmount,
            status: 'issued',
            issuedByKeyId: keyId,
            xml,
            items: {
              create: details.map((d) => ({
                seq: d.AllowanceSequenceNumber,
                originalInvoiceNumber: d.OriginalInvoiceNumber,
                originalInvoiceDate: d.OriginalInvoiceDate,
                originalSeq: d.OriginalSequenceNumber ? Number(d.OriginalSequenceNumber) : null,
                description: d.OriginalDescription,
                quantity: d.Quantity,
                unit: d.Unit ?? null,
                unitPrice: d.UnitPrice,
                amount: d.Amount,
                tax: d.Tax,
                taxType: d.TaxType,
              })),
            },
          },
          include: { items: true },
        })
        // 冪等鍵跟折讓一起寫入，理由同 invoice-service 的 create
        const [row] = await prisma.$transaction([
          createAllowance,
          ...(idem
            ? [prisma.idempotencyKey.create({ data: { ...idem, invoiceNumber: number } })]
            : []),
        ])
        created = row
      } catch (e) {
        // 同一天同時開兩張會撞號，重算一次再試
        if (attempt === 2) throw e
      }
    }
    if (!created) throw new InvoiceError(500, 'allocate_failed', '折讓單號配號失敗')

    // 5. 寫進 Turnkey 來源目錄；失敗不影響「已開立」，狀態留 issued，由 delivery.ts 每分鐘補寫
    try {
      const path = await deliverAllowance(prisma, cfg, created.number)
      return { ...created, status: 'queued' as const, xmlPath: path }
    } catch (e) {
      await prisma.transportLog.create({
        data: {
          allowanceId: created.id,
          kind: 'error',
          ok: false,
          message: `寫入 Turnkey 目錄失敗：${e instanceof Error ? e.message : e}`,
        },
      })
      return created
    }
  }

  /**
   * 作廢折讓證明單（G0501）。
   * 跟發票作廢同樣的取捨：還躺在來源目錄就直接把檔案撤掉，已經被 Turnkey 取走才送 G0501。
   * 折讓沒有「只能作廢本期」的限制。
   */
  const voidAllowance = (...args: Parameters<typeof voidOne>) =>
    deliveryLock.run(`allowance:${args[0]}`, () => voidOne(...args))

  async function voidOne(
    number: string,
    reason: string,
    keyId: string | null = null,
    now = new Date(),
  ) {
    const a = await prisma.allowance.findUnique({ where: { number } })
    if (!a) throw new InvoiceError(404, 'not_found', '找不到這張折讓證明單')
    if (a.status === 'voided') throw new InvoiceError(409, 'already_voided', '這張已經作廢')

    let sentG0501 = false
    let removedLocal = false
    if ((a.status === 'issued' || a.status === 'queued') && a.xmlPath) {
      try {
        await unlink(a.xmlPath)
        removedLocal = true
      } catch {
        /* 已被 Turnkey 搬走 → 要送 G0501 */
      }
    }
    let voidXmlPath: string | null = null
    if (!removedLocal && a.status !== 'issued') {
      const { date, time } = taipeiDateTime(now)
      const settings = await getSettings(prisma, cfg)
      const xml = buildG0501Xml({
        CancelAllowanceNumber: a.number,
        AllowanceDate: a.allowanceDate,
        BuyerId: a.buyerTaxId,
        SellerId: settings.sellerTaxId,
        CancelDate: date,
        CancelTime: time,
        CancelReason: reason.slice(0, 20),
      })
      const dir =
        a.buyerTaxId === B2C_BUYER_IDENTIFIER ? cfg.TURNKEY_B2C_SRC_DIR : cfg.TURNKEY_B2B_SRC_DIR
      voidXmlPath = await writeToTurnkeyDir(dir, 'G0501', a.number, xml)
      await prisma.transportLog.create({
        data: {
          allowanceId: a.id,
          kind: 'void-written',
          message: `作廢折讓 XML 已寫入 ${voidXmlPath}`,
        },
      })
      sentG0501 = true
    } else {
      await prisma.transportLog.create({
        data: {
          allowanceId: a.id,
          kind: 'void-local',
          message: '尚未上傳，直接撤回，不送大平台',
        },
      })
    }
    const updated = await prisma.allowance.update({
      where: { id: a.id },
      data: {
        status: 'voided',
        voidReason: reason,
        voidedAt: now,
        voidedByKeyId: keyId,
        voidXmlPath,
      },
      include: { items: true },
    })
    return { allowance: updated, sentG0501 }
  }

  return { create, voidAllowance }
}
