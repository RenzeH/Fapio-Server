import { unlink } from 'node:fs/promises'
import {
  B2C_BUYER_IDENTIFIER,
  buildF0401Xml,
  buildF0501Xml,
  buildQrPayload,
  computeAmountFromTaxIncluded,
  expandTrackRange,
  type F0401Invoice,
  invoicePeriod,
  normalizeItems,
  randomCode,
  taipeiDateTime,
} from '@fapio/core'
import { allocateTrackNumber, type InvoiceStatus, type PrismaClient } from '@fapio/db'
import { uploadDir, writeToTurnkeyDir } from '@fapio/turnkey'
import { z } from 'zod'
import type { Config } from './config.js'
import { deliverInvoice, deliveryLock } from './delivery.js'
import { hasControlChars, isValidTaxId } from './security.js'
import { getSettings } from './settings.js'

/** MIG 的數量與單價最多 7 位小數 */
const atMost7Decimals = (n: number) => Number(n.toFixed(7)) === n

export const createInvoiceSchema = z
  .object({
    buyer: z
      .object({
        identifier: z
          .string()
          .regex(/^(\d{8}|0{10})$/)
          .default(B2C_BUYER_IDENTIFIER),
        name: z.string().max(60).default(''),
        email: z.string().email().optional(),
      })
      .default({ identifier: B2C_BUYER_IDENTIFIER, name: '' }),
    items: z
      .array(
        z.object({
          description: z
            .string()
            .min(1)
            .max(500)
            .refine((s) => !hasControlChars(s), '不可含控制字元'),
          quantity: z.number().positive().max(999_999).refine(atMost7Decimals, '小數最多 7 位'),
          unit: z
            .string()
            .max(6)
            .refine((s) => !hasControlChars(s), '不可含控制字元')
            .optional(),
          unitPrice: z
            .number()
            .nonnegative()
            .max(99_999_999)
            .refine(atMost7Decimals, '小數最多 7 位'),
        }),
      )
      .min(1)
      .max(999),
    taxType: z.enum(['1', '2', '3']).default('1'),
    /** 零稅率才要填：通關方式 1 非經海關出口、2 經海關出口；原因 71～79（營業稅法第 7 條各款） */
    customsClearanceMark: z.enum(['1', '2']).optional(),
    zeroTaxRateReason: z
      .string()
      .regex(/^7[1-9]$/, '零稅率原因為 71 到 79')
      .optional(),
    carrier: z
      .object({
        type: z.string().regex(/^[A-Z0-9]{6}$/, '載具類別 6 碼'),
        id: z
          .string()
          .min(1)
          .max(64)
          .refine((s) => !hasControlChars(s), '不可含控制字元'),
      })
      .optional(),
    donate: z.object({ npoban: z.string().regex(/^\d{3,7}$/, '捐贈碼 3 到 7 位數字') }).optional(),
    print: z.boolean().optional(),
    remark: z
      .string()
      .max(200)
      .refine((s) => !hasControlChars(s), '不可含控制字元')
      .optional(),
  })
  .superRefine((v, ctx) => {
    if (v.carrier && v.carrier.id !== v.carrier.id.trim())
      ctx.addIssue({ code: 'custom', path: ['carrier', 'id'], message: '載具號碼前後不可有空白' })
    for (const field of ['customsClearanceMark', 'zeroTaxRateReason'] as const)
      if (v.taxType === '2' && !v[field])
        ctx.addIssue({ code: 'custom', path: [field], message: '零稅率發票必填' })
    if (v.buyer.identifier !== B2C_BUYER_IDENTIFIER && !isValidTaxId(v.buyer.identifier))
      ctx.addIssue({
        code: 'custom',
        path: ['buyer', 'identifier'],
        message: '統一編號檢核碼不正確',
      })
    if (v.carrier?.type === '3J0002' && !/^\/[0-9A-Z.+-]{7}$/.test(v.carrier.id))
      ctx.addIssue({
        code: 'custom',
        path: ['carrier', 'id'],
        message: '手機條碼須為 / 開頭共 8 碼（大寫）',
      })
    if (v.carrier?.type === 'CQ0001' && !/^[A-Z]{2}\d{14}$/.test(v.carrier.id))
      ctx.addIssue({
        code: 'custom',
        path: ['carrier', 'id'],
        message: '自然人憑證條碼須為 2 英文＋14 數字',
      })
  })
export type CreateInvoiceInput = z.infer<typeof createInvoiceSchema>

export class InvoiceError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message)
  }
}

export function makeInvoiceService(prisma: PrismaClient, cfg: Config) {
  /** 賣方資料每次開票時取，因為 App 可能剛改過（見 settings.ts） */
  async function sellerBlock() {
    const s = await getSettings(prisma, cfg)
    return {
      Identifier: s.sellerTaxId,
      Name: s.sellerName,
      ...(s.sellerAddress ? { Address: s.sellerAddress } : {}),
      ...(s.sellerPersonInCharge ? { PersonInCharge: s.sellerPersonInCharge } : {}),
      ...(s.sellerEmail ? { EmailAddress: s.sellerEmail } : {}),
    }
  }

  /**
   * idem：冪等鍵跟發票寫在同一筆交易裡。分開寫的話，中間出錯會變成
   * 「發票開好了但鍵沒記到」，對方照文件帶同一個鍵重試就會開出第二張。
   */
  async function create(
    input: CreateInvoiceInput,
    keyId: string | null = null,
    now = new Date(),
    idem: { apiKeyId: string; key: string; requestHash: string } | null = null,
  ) {
    const period = invoicePeriod(now)
    const isB2B = input.buyer.identifier !== B2C_BUYER_IDENTIFIER
    if (isB2B && !input.buyer.name)
      throw new InvoiceError(400, 'buyer_name_required', 'B2B 發票必須有買方名稱')
    if (input.carrier && input.donate)
      throw new InvoiceError(400, 'carrier_and_donate', '載具與捐贈不能同時選')
    const printMark: 'Y' | 'N' =
      input.print === true || (!input.carrier && !input.donate) ? 'Y' : 'N'

    if (printMark === 'Y' && input.donate)
      throw new InvoiceError(400, 'donate_and_print', '捐贈的發票不能列印證明聯')
    if (printMark === 'Y' && input.carrier && !(isB2B && input.carrier.type === '3J0002'))
      throw new InvoiceError(
        400,
        'carrier_and_print',
        '存進載具的發票不能列印證明聯（買方是公司且用手機條碼時除外）',
      )
    const seller = await sellerBlock()
    if (!seller.Address)
      throw new InvoiceError(
        409,
        'seller_address_required',
        '還沒填公司地址。財政部規定發票要有賣方地址，請先到 App 的設定填好再開票',
      )

    const items = normalizeItems(
      input.items.map((i) => ({
        Description: i.description,
        Quantity: i.quantity,
        UnitPrice: i.unitPrice,
        ...(i.unit ? { Unit: i.unit } : {}),
      })),
    )
    const amount = computeAmountFromTaxIncluded(items, input.taxType)
    if (amount.TotalAmount <= 0) throw new InvoiceError(400, 'zero_amount', '總金額必須大於 0')
    if (amount.TotalAmount > 2_000_000_000)
      throw new InvoiceError(400, 'amount_too_large', '總金額超過上限')

    const alloc = await allocateTrackNumber(prisma, period)
    if (!alloc)
      throw new InvoiceError(
        409,
        'track_exhausted',
        `期別 ${period} 已無可用字軌，請先新增字軌區段`,
      )

    const { date, time } = taipeiDateTime(now)
    const code = randomCode()
    const settings = await getSettings(prisma, cfg)
    const inv: F0401Invoice = {
      Main: {
        InvoiceNumber: alloc.number,
        InvoiceDate: date,
        InvoiceTime: time,
        Seller: seller,
        // 消費者沒有留名字時，MIG 要求填「個人識別碼」，用這張的隨機碼；0000 不被接受
        Buyer: {
          Identifier: input.buyer.identifier,
          Name: input.buyer.name || (code === '0000' ? '消費者' : code),
        },
        InvoiceType: '07',
        DonateMark: input.donate ? '1' : '0',
        ...(input.carrier
          ? {
              Carrier: {
                CarrierType: input.carrier.type,
                CarrierId1: input.carrier.id,
                CarrierId2: input.carrier.id,
              },
            }
          : {}),
        PrintMark: printMark,
        ...(input.donate ? { NPOBAN: input.donate.npoban } : {}),
        RandomNumber: code,
        ...(input.taxType === '2'
          ? {
              CustomsClearanceMark: input.customsClearanceMark,
              ZeroTaxRateReason: input.zeroTaxRateReason,
            }
          : {}),
        ...(input.remark ? { MainRemark: input.remark } : {}),
      },
      Details: items,
      Amount: amount,
    }
    let xml: string
    try {
      xml = buildF0401Xml(inv)
    } catch (e) {
      // 驗證沒過就把號碼還回去，不能燒掉一個號
      await prisma.trackNumber.update({ where: { id: alloc.id }, data: { state: 'unused' } })
      throw new InvoiceError(400, 'invalid_invoice', e instanceof Error ? e.message : String(e))
    }

    // 證明聯 QR（規格 v1.9）。沒有金鑰就先不簽，發票照開，之後可以補簽。
    let qr: { left: string; right: string } | null = null
    if (settings.qrAesKey) {
      try {
        qr = buildQrPayload({
          invoiceNumber: alloc.number,
          invoiceDate: date,
          randomCode: code,
          salesAmount: amount.SalesAmount,
          totalAmount: amount.TotalAmount,
          buyerTaxId: input.buyer.identifier,
          sellerTaxId: settings.sellerTaxId,
          items: items.map((it) => ({
            description: it.Description,
            quantity: it.Quantity,
            unitPrice: it.UnitPrice,
          })),
          aesKeyHex: settings.qrAesKey,
        })
      } catch (e) {
        // QR 算不出來不能擋開票，但要留紀錄
        console.error('[qr]', e instanceof Error ? e.message : e)
      }
    }

    const createInvoice = prisma.invoice.create({
      data: {
        number: alloc.number,
        trackNumberId: alloc.id,
        period,
        randomCode: code,
        invoiceDate: date,
        invoiceTime: time,
        issuedAt: now,
        buyerTaxId: input.buyer.identifier,
        buyerName: input.buyer.name,
        buyerEmail: input.buyer.email ?? null,
        taxType: input.taxType,
        taxRate: amount.TaxRate,
        carrierType: input.carrier?.type ?? null,
        carrierId1: input.carrier?.id ?? null,
        carrierId2: input.carrier?.id ?? null,
        npoban: input.donate?.npoban ?? null,
        printMark,
        salesAmount: amount.SalesAmount,
        freeTaxAmount: amount.FreeTaxSalesAmount,
        zeroTaxAmount: amount.ZeroTaxSalesAmount,
        taxAmount: amount.TaxAmount,
        totalAmount: amount.TotalAmount,
        status: 'issued',
        issuedByKeyId: keyId,
        qrLeft: qr?.left ?? null,
        qrRight: qr?.right ?? null,
        xml,
        items: {
          create: items.map((it) => ({
            seq: it.SequenceNumber,
            description: it.Description,
            quantity: it.Quantity,
            unit: it.Unit ?? null,
            unitPrice: it.UnitPrice,
            amount: it.Amount,
          })),
        },
      },
      include: { items: true },
    })
    const [created] = await prisma.$transaction([
      createInvoice,
      prisma.trackNumber.update({ where: { id: alloc.id }, data: { state: 'issued' } }),
      ...(idem
        ? [prisma.idempotencyKey.create({ data: { ...idem, invoiceNumber: alloc.number } })]
        : []),
    ])

    // 寫進 Turnkey 目錄；失敗不影響「已開立」這件事，狀態留 issued，由 delivery.ts 每分鐘補寫
    try {
      const path = await deliverInvoice(prisma, cfg, created.number)
      return { ...created, status: 'queued' as InvoiceStatus, xmlPath: path }
    } catch (e) {
      await prisma.transportLog.create({
        data: {
          invoiceId: created.id,
          kind: 'error',
          ok: false,
          message: `寫入 Turnkey 目錄失敗：${e instanceof Error ? e.message : e}`,
        },
      })
      return created
    }
  }

  const voidInvoice = (...args: Parameters<typeof voidOne>) =>
    deliveryLock.run(`invoice:${args[0]}`, () => voidOne(...args))

  async function voidOne(
    number: string,
    reason: string,
    keyId: string | null = null,
    now = new Date(),
  ) {
    const inv = await prisma.invoice.findUnique({ where: { number } })
    if (!inv) throw new InvoiceError(404, 'not_found', '找不到這張發票')
    if (inv.status === 'voided') throw new InvoiceError(409, 'already_voided', '這張已經作廢')
    if (inv.period !== invoicePeriod(now))
      throw new InvoiceError(409, 'period_closed', '只能作廢本期的發票；跨期請走折讓')

    // 還在來源目錄、Turnkey 尚未取走 → 直接把檔案撤掉，不用送 F0501
    let sentF0501 = false
    let removedLocal = false
    if ((inv.status === 'issued' || inv.status === 'queued') && inv.xmlPath) {
      try {
        await unlink(inv.xmlPath)
        removedLocal = true
      } catch {
        /* 檔案已被 Turnkey 搬走 → 需要送 F0501 */
      }
    }
    if (!removedLocal && inv.status !== 'issued') {
      const { date, time } = taipeiDateTime(now)
      const xml = buildF0501Xml({
        CancelInvoiceNumber: inv.number,
        InvoiceDate: inv.invoiceDate,
        BuyerId: inv.buyerTaxId,
        SellerId: (await getSettings(prisma, cfg)).sellerTaxId,
        CancelDate: date,
        CancelTime: time,
        CancelReason: reason.slice(0, 20),
      })
      const dir = uploadDir(cfg.TURNKEY_WORK_DIR, 'F0501')
      const path = await writeToTurnkeyDir(dir, 'F0501', inv.number, xml)
      await prisma.transportLog.create({
        data: { invoiceId: inv.id, kind: 'void-written', message: `作廢 XML 已寫入 ${path}` },
      })
      sentF0501 = true
    } else {
      await prisma.transportLog.create({
        data: { invoiceId: inv.id, kind: 'void-local', message: '尚未上傳，直接撤回，不送大平台' },
      })
    }
    const updated = await prisma.invoice.update({
      where: { id: inv.id },
      data: { status: 'voided', voidReason: reason, voidedAt: now, voidedByKeyId: keyId },
    })
    await prisma.trackNumber.update({ where: { id: inv.trackNumberId }, data: { state: 'voided' } })
    return { invoice: updated, sentF0501 }
  }

  async function addTrackSegment(
    prefix: string,
    start: number,
    end: number,
    period: string,
    source = 'manual',
  ) {
    const numbers = expandTrackRange(prefix, start, end) // 這裡會擋掉尾數不是 00/50、49/99 的區段
    const dup = await prisma.trackNumber.findFirst({
      where: { number: { in: numbers } },
      select: { number: true },
    })
    if (dup) throw new InvoiceError(409, 'track_overlap', `號碼 ${dup.number} 已存在，區段重疊`)
    const seg = await prisma.trackSegment.create({ data: { period, prefix, start, end, source } })
    await prisma.trackNumber.createMany({
      data: numbers.map((n) => ({ segmentId: seg.id, period, number: n })),
    })
    return { ...seg, count: numbers.length }
  }

  return { create, voidInvoice, addTrackSegment }
}
