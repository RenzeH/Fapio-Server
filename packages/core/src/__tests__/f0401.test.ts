import { describe, expect, it } from 'vitest'
import type { F0401Invoice } from '../index.js'
import { buildF0401Xml, computeAmountFromTaxIncluded, normalizeItems } from '../index.js'

function sample(): F0401Invoice {
  const Details = normalizeItems([
    { Description: '美式咖啡', Quantity: 1, Unit: '杯', UnitPrice: 80 },
  ])
  return {
    Main: {
      InvoiceNumber: 'AB12345678',
      InvoiceDate: '20260601',
      InvoiceTime: '14:30:00',
      Seller: { Identifier: '12345675', Name: '示範商店', Address: '臺南市東區裕農路 123 號' },
      Buyer: { Identifier: '0000000000', Name: '4321' },
      InvoiceType: '07',
      DonateMark: '0',
      Carrier: { CarrierType: '3J0002', CarrierId1: '/ABC+123', CarrierId2: '/ABC+123' },
      PrintMark: 'N',
      RandomNumber: '4321',
    },
    Details,
    Amount: computeAmountFromTaxIncluded(Details),
  }
}

describe('F0401 XML', () => {
  it('產生符合 MIG 4.1 命名空間與順序的 XML', () => {
    const xml = buildF0401Xml(sample())
    expect(xml).toContain('<Invoice xmlns="urn:GEINV:eInvoiceMessage:F0401:4.1">')
    const order = [
      '<InvoiceNumber>',
      '<InvoiceDate>',
      '<Seller>',
      '<Buyer>',
      '<InvoiceType>',
      '<DonateMark>',
      '<CarrierType>',
      '<PrintMark>',
      '<RandomNumber>',
      '<Details>',
      '<Amount>',
    ]
    const idx = order.map((t) => xml.indexOf(t))
    expect(idx.every((i) => i >= 0)).toBe(true)
    expect([...idx].sort((a, b) => a - b)).toEqual(idx)
    expect(xml).toContain('<SalesAmount>76</SalesAmount>')
    expect(xml).toContain('<TaxAmount>4</TaxAmount>')
    expect(xml).toContain('<TotalAmount>80</TotalAmount>')
  })

  it('金額不平衡會被擋下', () => {
    const inv = sample()
    inv.Amount.TotalAmount = 81
    expect(() => buildF0401Xml(inv)).toThrow(/總計/)
  })

  it('捐贈發票沒有捐贈碼會被擋下', () => {
    const inv = sample()
    inv.Main.DonateMark = '1'
    delete inv.Main.Carrier
    expect(() => buildF0401Xml(inv)).toThrow(/捐贈碼/)
  })

  it('B2C 不列印、無載具、未捐贈會被擋下', () => {
    const inv = sample()
    delete inv.Main.Carrier
    expect(() => buildF0401Xml(inv)).toThrow(/無處可去/)
  })
})

describe('含稅反推', () => {
  it('80 元含稅 → 銷售額 76、稅額 4', () => {
    const a = computeAmountFromTaxIncluded(
      normalizeItems([{ Description: 'x', Quantity: 1, UnitPrice: 80 }]),
    )
    expect(a).toMatchObject({ SalesAmount: 76, TaxAmount: 4, TotalAmount: 80, TaxType: '1' })
  })
  it('105 元含稅 → 銷售額 100、稅額 5', () => {
    const a = computeAmountFromTaxIncluded(
      normalizeItems([{ Description: 'x', Quantity: 3, UnitPrice: 35 }]),
    )
    expect(a).toMatchObject({ SalesAmount: 100, TaxAmount: 5, TotalAmount: 105 })
  })
})
