import { z } from 'zod'

const taxId = z.string().regex(/^(\d{8}|0{10})$/, '統編須為 8 碼數字，B2C 買方為 10 個 0')
const party = z.object({
  Identifier: taxId,
  Name: z.string(),
  Address: z.string().optional(),
  PersonInCharge: z.string().optional(),
  TelephoneNumber: z.string().optional(),
  FacsimileNumber: z.string().optional(),
  EmailAddress: z.string().optional(),
  CustomerNumber: z.string().optional(),
  RoleRemark: z.string().optional(),
})

export const f0401Schema = z
  .object({
    Main: z.object({
      InvoiceNumber: z.string().regex(/^[A-Z]{2}\d{8}$/, '發票號碼格式：2 英文字母 + 8 數字'),
      InvoiceDate: z.string().regex(/^\d{8}$/, '日期格式 YYYYMMDD'),
      InvoiceTime: z.string().regex(/^\d{2}:\d{2}:\d{2}$/, '時間格式 HH:mm:ss'),
      Seller: party,
      Buyer: party,
      CheckNumber: z.string().optional(),
      BuyerRemark: z.enum(['1', '2', '3', '4']).optional(),
      MainRemark: z.string().max(200).optional(),
      CustomsClearanceMark: z.enum(['1', '2']).optional(),
      Category: z.string().optional(),
      RelateNumber: z.string().optional(),
      InvoiceType: z.enum(['07', '08']),
      GroupMark: z.string().optional(),
      DonateMark: z.enum(['0', '1']),
      Carrier: z
        .object({ CarrierType: z.string(), CarrierId1: z.string(), CarrierId2: z.string() })
        .optional(),
      PrintMark: z.enum(['Y', 'N']),
      NPOBAN: z.string().optional(),
      RandomNumber: z.string().regex(/^\d{4}$/, '隨機碼 4 位數字'),
    }),
    Details: z
      .array(
        z.object({
          Description: z.string().min(1).max(500),
          Quantity: z.number().positive(),
          Unit: z.string().max(6).optional(),
          UnitPrice: z.number().nonnegative(),
          Amount: z.number().nonnegative(),
          SequenceNumber: z.number().int().positive(),
          Remark: z.string().optional(),
          RelateNumber: z.string().optional(),
        }),
      )
      .min(1)
      .max(9999),
    Amount: z.object({
      SalesAmount: z.number().int().nonnegative(),
      FreeTaxSalesAmount: z.number().int().nonnegative(),
      ZeroTaxSalesAmount: z.number().int().nonnegative(),
      TaxType: z.enum(['1', '2', '3', '4', '9']),
      TaxRate: z.number().nonnegative(),
      TaxAmount: z.number().int().nonnegative(),
      TotalAmount: z.number().int().nonnegative(),
      DiscountAmount: z.number().optional(),
      OriginalCurrencyAmount: z.number().optional(),
      ExchangeRate: z.number().optional(),
      Currency: z.string().optional(),
    }),
  })
  .superRefine((inv, ctx) => {
    if (inv.Main.DonateMark === '1' && !inv.Main.NPOBAN) {
      ctx.addIssue({ code: 'custom', path: ['Main', 'NPOBAN'], message: '捐贈發票必須填捐贈碼' })
    }
    if (inv.Main.DonateMark === '1' && inv.Main.Carrier) {
      ctx.addIssue({ code: 'custom', path: ['Main', 'Carrier'], message: '捐贈發票不可同時有載具' })
    }
    if (
      inv.Main.PrintMark === 'N' &&
      !inv.Main.Carrier &&
      inv.Main.DonateMark === '0' &&
      inv.Main.Buyer.Identifier === '0000000000'
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['Main', 'PrintMark'],
        message: 'B2C 不列印且無載具、未捐贈，發票會無處可去',
      })
    }
    const sum =
      inv.Amount.SalesAmount +
      inv.Amount.FreeTaxSalesAmount +
      inv.Amount.ZeroTaxSalesAmount +
      inv.Amount.TaxAmount
    if (sum !== inv.Amount.TotalAmount) {
      ctx.addIssue({
        code: 'custom',
        path: ['Amount', 'TotalAmount'],
        message: `總計 ${inv.Amount.TotalAmount} ≠ 銷售額+免稅+零稅+稅額 ${sum}`,
      })
    }
    inv.Details.forEach((d, i) => {
      if (d.SequenceNumber !== i + 1) {
        ctx.addIssue({
          code: 'custom',
          path: ['Details', i, 'SequenceNumber'],
          message: '明細序號必須從 1 連續遞增',
        })
      }
    })
  })

export type F0401Input = z.input<typeof f0401Schema>
