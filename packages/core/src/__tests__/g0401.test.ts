import { describe, expect, it } from 'vitest'
import { buildG0401Xml, buildG0501Xml, type G0401Input } from '../index.js'

const seller = {
  Identifier: '12345675',
  Name: '示範商店',
  Address: '臺南市東區裕農路 123 號',
}
const buyer = { Identifier: '87654322', Name: '範例科技有限公司' }

/** 一張 10,500 元（未稅）＋ 525 稅的折讓 */
function input(over: Partial<G0401Input> = {}): G0401Input {
  return {
    Main: {
      AllowanceNumber: 'A202609200001',
      AllowanceDate: '20260920',
      Seller: seller,
      Buyer: buyer,
    },
    Details: [
      {
        OriginalInvoiceDate: '20260901',
        OriginalInvoiceNumber: 'AB12345711',
        OriginalSequenceNumber: '1',
        OriginalDescription: '網站維護服務 · 2026 年 9 月',
        Quantity: 1,
        UnitPrice: 10_500,
        Amount: 10_500,
        Tax: 525,
        AllowanceSequenceNumber: 1,
        TaxType: '1',
      },
    ],
    Amount: { TaxAmount: 525, TotalAmount: 10_500 },
    ...over,
  } as G0401Input
}

describe('G0401 折讓證明單', () => {
  it('依 MIG 順序產生 XML，折讓種類固定為賣方開立', () => {
    const xml = buildG0401Xml(input())
    expect(xml).toContain('<Allowance xmlns="urn:GEINV:eInvoiceMessage:G0401:4.1">')
    expect(xml).toContain('<AllowanceType>2</AllowanceType>')
    expect(xml).toContain('<OriginalInvoiceNumber>AB12345711</OriginalInvoiceNumber>')
    // Main → Details → Amount，且 Main 內 AllowanceNumber 在 Seller 之前
    expect(xml.indexOf('<Main>')).toBeLessThan(xml.indexOf('<Details>'))
    expect(xml.indexOf('<Details>')).toBeLessThan(xml.indexOf('<Amount>'))
    expect(xml.indexOf('<AllowanceNumber>')).toBeLessThan(xml.indexOf('<Seller>'))
    expect(xml.indexOf('<Seller>')).toBeLessThan(xml.indexOf('<Buyer>'))
  })

  it('賣方地址必填（MIG 特別註明）', () => {
    const bad = input()
    bad.Main.Seller = { Identifier: '12345675', Name: '示範商店' } as typeof seller
    expect(() => buildG0401Xml(bad)).toThrow(/地址/)
  })

  it('合計對不上明細就擋下來', () => {
    expect(() => buildG0401Xml(input({ Amount: { TaxAmount: 500, TotalAmount: 10_500 } }))).toThrow(
      /525/,
    )
  })

  it('折讓單號最長 16 碼', () => {
    const bad = input()
    bad.Main.AllowanceNumber = '12345678901234567'
    expect(() => buildG0401Xml(bad)).toThrow()
  })

  it('明細排列序號不可重複', () => {
    const base = input()
    const first = base.Details[0]
    if (!first) throw new Error('測試資料至少要有一筆明細')
    const two: G0401Input = {
      ...base,
      Details: [first, { ...first }],
      Amount: { TaxAmount: 1050, TotalAmount: 21_000 },
    }
    expect(() => buildG0401Xml(two)).toThrow(/序號/)
  })
})

describe('G0501 作廢折讓', () => {
  it('產生作廢 XML', () => {
    const xml = buildG0501Xml({
      CancelAllowanceNumber: 'A202609200001',
      AllowanceDate: '20260920',
      BuyerId: '87654322',
      SellerId: '12345675',
      CancelDate: '20260921',
      CancelTime: '10:05:00',
      CancelReason: '折讓金額開錯',
    })
    expect(xml).toContain('<CancelAllowance xmlns="urn:GEINV:eInvoiceMessage:G0501:4.1">')
    expect(xml).toContain('<AllowanceType>2</AllowanceType>')
    expect(xml.indexOf('<CancelAllowanceNumber>')).toBeLessThan(xml.indexOf('<AllowanceDate>'))
  })
})
