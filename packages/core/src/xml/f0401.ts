import { create } from 'xmlbuilder2'
import type { XMLBuilder } from 'xmlbuilder2/lib/interfaces.js'
import { f0401Schema } from '../mig/schema.js'
import type { F0401Invoice, Party } from '../mig/types.js'

export const F0401_NAMESPACE = 'urn:GEINV:eInvoiceMessage:F0401:4.1'

/** 依 MIG 的元素順序輸出（大平台以 XSD 驗證，順序錯就退件） */
const PARTY_ORDER: Array<keyof Party> = [
  'Identifier',
  'Name',
  'Address',
  'PersonInCharge',
  'TelephoneNumber',
  'FacsimileNumber',
  'EmailAddress',
  'CustomerNumber',
  'RoleRemark',
]

function writeParty(parent: XMLBuilder, name: string, p: Party): void {
  const node = parent.ele(name)
  for (const k of PARTY_ORDER) {
    const v = p[k]
    if (v !== undefined) node.ele(k).txt(v)
  }
}

function fmt(n: number): string {
  return String(n)
}

/**
 * 產生 F0401（存證開立發票）XML 字串。
 * 先過 zod 驗證，再依 MIG 4.1 順序輸出。
 */
export function buildF0401Xml(invoice: F0401Invoice): string {
  const inv = f0401Schema.parse(invoice)
  const m = inv.Main
  const doc = create({ version: '1.0', encoding: 'UTF-8' }).ele('Invoice', {
    xmlns: F0401_NAMESPACE,
  })

  const main = doc.ele('Main')
  main.ele('InvoiceNumber').txt(m.InvoiceNumber)
  main.ele('InvoiceDate').txt(m.InvoiceDate)
  main.ele('InvoiceTime').txt(m.InvoiceTime)
  writeParty(main, 'Seller', m.Seller)
  writeParty(main, 'Buyer', m.Buyer)
  if (m.BuyerRemark) main.ele('BuyerRemark').txt(m.BuyerRemark)
  if (m.MainRemark) main.ele('MainRemark').txt(m.MainRemark)
  if (m.CustomsClearanceMark) main.ele('CustomsClearanceMark').txt(m.CustomsClearanceMark)
  if (m.Category) main.ele('Category').txt(m.Category)
  if (m.RelateNumber) main.ele('RelateNumber').txt(m.RelateNumber)
  main.ele('InvoiceType').txt(m.InvoiceType)
  if (m.GroupMark) main.ele('GroupMark').txt(m.GroupMark)
  main.ele('DonateMark').txt(m.DonateMark)
  if (m.Carrier) {
    main.ele('CarrierType').txt(m.Carrier.CarrierType)
    main.ele('CarrierId1').txt(m.Carrier.CarrierId1)
    main.ele('CarrierId2').txt(m.Carrier.CarrierId2)
  }
  main.ele('PrintMark').txt(m.PrintMark)
  if (m.NPOBAN) main.ele('NPOBAN').txt(m.NPOBAN)
  main.ele('RandomNumber').txt(m.RandomNumber)
  if (m.ZeroTaxRateReason) main.ele('ZeroTaxRateReason').txt(m.ZeroTaxRateReason)

  const details = doc.ele('Details')
  for (const d of inv.Details) {
    const item = details.ele('ProductItem')
    item.ele('Description').txt(d.Description)
    item.ele('Quantity').txt(fmt(d.Quantity))
    if (d.Unit) item.ele('Unit').txt(d.Unit)
    item.ele('UnitPrice').txt(fmt(d.UnitPrice))
    item.ele('TaxType').txt(d.TaxType ?? inv.Amount.TaxType)
    item.ele('Amount').txt(fmt(d.Amount))
    item.ele('SequenceNumber').txt(String(d.SequenceNumber))
    if (d.Remark) item.ele('Remark').txt(d.Remark)
    if (d.RelateNumber) item.ele('RelateNumber').txt(d.RelateNumber)
  }

  const a = inv.Amount
  const amount = doc.ele('Amount')
  amount.ele('SalesAmount').txt(String(a.SalesAmount))
  amount.ele('FreeTaxSalesAmount').txt(String(a.FreeTaxSalesAmount))
  amount.ele('ZeroTaxSalesAmount').txt(String(a.ZeroTaxSalesAmount))
  amount.ele('TaxType').txt(a.TaxType)
  amount.ele('TaxRate').txt(String(a.TaxRate))
  amount.ele('TaxAmount').txt(String(a.TaxAmount))
  amount.ele('TotalAmount').txt(String(a.TotalAmount))
  if (a.DiscountAmount !== undefined) amount.ele('DiscountAmount').txt(String(a.DiscountAmount))
  if (a.OriginalCurrencyAmount !== undefined)
    amount.ele('OriginalCurrencyAmount').txt(String(a.OriginalCurrencyAmount))
  if (a.ExchangeRate !== undefined) amount.ele('ExchangeRate').txt(String(a.ExchangeRate))
  if (a.Currency) amount.ele('Currency').txt(a.Currency)

  return doc.end({ prettyPrint: true })
}
