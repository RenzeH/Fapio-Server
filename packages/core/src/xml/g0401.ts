import { create } from 'xmlbuilder2'
import type { XMLBuilder } from 'xmlbuilder2/lib/interfaces.js'
import { z } from 'zod'
import type { Party } from '../mig/types.js'

export const G0401_NAMESPACE = 'urn:GEINV:eInvoiceMessage:G0401:4.1'

/**
 * G0401 平台存證開立折讓證明單。
 *
 * MIG 4.0 起 B0401（B2B）與 D0401（B2C）合併成 G0401；4.1 再依統一發票使用辦法
 * 第 20 條之 1 修正成**只能由賣方開立**，所以 AllowanceType 固定是 "2"。
 *
 * ⚠️ 明細的 Amount 是**不含稅**的進貨額（整數），跟 F0401 開立時用含稅單價反推的算法
 * 不是同一回事，不要共用 amount.ts 的函式。
 */
const taxId = z.string().regex(/^(\d{8}|0{10})$/, '統編須為 8 碼數字，B2C 買方為 10 個 0')

const party = z.object({
  Identifier: taxId,
  Name: z.string().min(1),
  Address: z.string().optional(),
  PersonInCharge: z.string().optional(),
  TelephoneNumber: z.string().optional(),
  FacsimileNumber: z.string().optional(),
  EmailAddress: z.string().optional(),
  CustomerNumber: z.string().optional(),
})

export const g0401Schema = z
  .object({
    Main: z.object({
      /** 1~16 碼，**跨年也不得重複**，重複會被平台剔退 */
      AllowanceNumber: z.string().min(1).max(16),
      /** 折讓證明單日期 YYYYMMDD */
      AllowanceDate: z.string().regex(/^\d{8}$/, '日期格式 YYYYMMDD'),
      /** MIG 註明賣方地址為必填（缺欄位與空字串在 superRefine 一起擋，錯誤訊息才一致） */
      Seller: party,
      Buyer: party,
      /** 如賣方變更統編或合併消滅時填列 */
      OriginalInvoiceSellerId: taxId.optional(),
      OriginalInvoiceBuyerId: taxId.optional(),
    }),
    Details: z
      .array(
        z.object({
          /** 原發票日期 YYYYMMDD */
          OriginalInvoiceDate: z.string().regex(/^\d{8}$/),
          OriginalInvoiceNumber: z.string().regex(/^[A-Z]{2}\d{8}$/),
          /** 對應原發票明細的排列序號 */
          OriginalSequenceNumber: z.string().max(4).optional(),
          OriginalDescription: z.string().min(1).max(500),
          Quantity: z.number().positive(),
          Unit: z.string().max(6).optional(),
          UnitPrice: z.number().nonnegative(),
          /** 不含稅之進貨額，國內營業人應為整數 */
          Amount: z.number().int().nonnegative(),
          /** 營業稅額，整數 */
          Tax: z.number().int().nonnegative(),
          /** 折讓證明單明細排列序號 */
          AllowanceSequenceNumber: z.number().int().positive().max(9999),
          TaxType: z.enum(['1', '2', '3']),
        }),
      )
      .min(1)
      .max(9999),
    Amount: z.object({
      /** 營業稅額合計，不得為負 */
      TaxAmount: z.number().int().nonnegative(),
      /** 不含稅之進貨額合計，不得為負 */
      TotalAmount: z.number().int().nonnegative(),
    }),
  })
  .superRefine((v, ctx) => {
    if (!v.Main.Seller.Address?.trim())
      ctx.addIssue({
        code: 'custom',
        path: ['Main', 'Seller', 'Address'],
        message: '折讓證明單的賣方地址必填',
      })
    const tax = v.Details.reduce((s, d) => s + d.Tax, 0)
    const total = v.Details.reduce((s, d) => s + d.Amount, 0)
    if (tax !== v.Amount.TaxAmount)
      ctx.addIssue({
        code: 'custom',
        path: ['Amount', 'TaxAmount'],
        message: `稅額合計應為 ${tax}`,
      })
    if (total !== v.Amount.TotalAmount)
      ctx.addIssue({
        code: 'custom',
        path: ['Amount', 'TotalAmount'],
        message: `金額合計應為 ${total}`,
      })
    const seqs = v.Details.map((d) => d.AllowanceSequenceNumber)
    if (new Set(seqs).size !== seqs.length)
      ctx.addIssue({ code: 'custom', path: ['Details'], message: '折讓明細排列序號不可重複' })
  })

export type G0401Input = z.input<typeof g0401Schema>

/** 賣方開立（作廢）折讓證明通知單。4.1 之後我們只會用 2。 */
export const ALLOWANCE_TYPE_SELLER = '2'

const PARTY_ORDER: Array<keyof Party> = [
  'Identifier',
  'Name',
  'Address',
  'PersonInCharge',
  'TelephoneNumber',
  'FacsimileNumber',
  'EmailAddress',
  'CustomerNumber',
]

function writeParty(parent: XMLBuilder, name: string, p: Record<string, string | undefined>): void {
  const node = parent.ele(name)
  for (const k of PARTY_ORDER) {
    const v = p[k]
    if (v !== undefined) node.ele(k).txt(v)
  }
}

/** 產生 G0401 XML。元素順序照 MIG，順序錯 XSD 會退件。 */
export function buildG0401Xml(input: G0401Input): string {
  const v = g0401Schema.parse(input)
  const doc = create({ version: '1.0', encoding: 'UTF-8' }).ele('Allowance', {
    xmlns: G0401_NAMESPACE,
  })

  const main = doc.ele('Main')
  main.ele('AllowanceNumber').txt(v.Main.AllowanceNumber)
  main.ele('AllowanceDate').txt(v.Main.AllowanceDate)
  writeParty(main, 'Seller', v.Main.Seller)
  writeParty(main, 'Buyer', v.Main.Buyer)
  main.ele('AllowanceType').txt(ALLOWANCE_TYPE_SELLER)
  if (v.Main.OriginalInvoiceSellerId)
    main.ele('OriginalInvoiceSellerId').txt(v.Main.OriginalInvoiceSellerId)
  if (v.Main.OriginalInvoiceBuyerId)
    main.ele('OriginalInvoiceBuyerId').txt(v.Main.OriginalInvoiceBuyerId)

  const details = doc.ele('Details')
  for (const d of v.Details) {
    const item = details.ele('ProductItem')
    item.ele('OriginalInvoiceDate').txt(d.OriginalInvoiceDate)
    item.ele('OriginalInvoiceNumber').txt(d.OriginalInvoiceNumber)
    if (d.OriginalSequenceNumber) item.ele('OriginalSequenceNumber').txt(d.OriginalSequenceNumber)
    item.ele('OriginalDescription').txt(d.OriginalDescription)
    item.ele('Quantity').txt(String(d.Quantity))
    if (d.Unit) item.ele('Unit').txt(d.Unit)
    item.ele('UnitPrice').txt(String(d.UnitPrice))
    item.ele('Amount').txt(String(d.Amount))
    item.ele('Tax').txt(String(d.Tax))
    item.ele('AllowanceSequenceNumber').txt(String(d.AllowanceSequenceNumber))
    item.ele('TaxType').txt(d.TaxType)
  }

  const amount = doc.ele('Amount')
  amount.ele('TaxAmount').txt(String(v.Amount.TaxAmount))
  amount.ele('TotalAmount').txt(String(v.Amount.TotalAmount))

  return doc.end({ prettyPrint: true })
}
