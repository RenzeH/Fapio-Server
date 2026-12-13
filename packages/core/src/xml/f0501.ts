import { create } from 'xmlbuilder2'
import { z } from 'zod'

export const F0501_NAMESPACE = 'urn:GEINV:eInvoiceMessage:F0501:4.1'

/** 存證作廢發票（F0501）的輸入 */
export const f0501Schema = z.object({
  CancelInvoiceNumber: z.string().regex(/^[A-Z]{2}\d{8}$/),
  /** 原發票日期 YYYYMMDD */
  InvoiceDate: z.string().regex(/^\d{8}$/),
  BuyerId: z.string().regex(/^(\d{8}|0{10})$/),
  SellerId: z.string().regex(/^\d{8}$/),
  /** 作廢日期 YYYYMMDD */
  CancelDate: z.string().regex(/^\d{8}$/),
  /** 作廢時間 HH:mm:ss */
  CancelTime: z.string().regex(/^\d{2}:\d{2}:\d{2}$/),
  CancelReason: z.string().min(1).max(20),
  ReturnTaxDocumentNumber: z.string().max(60).optional(),
  Remark: z.string().max(200).optional(),
})
export type F0501Input = z.input<typeof f0501Schema>

export function buildF0501Xml(input: F0501Input): string {
  const v = f0501Schema.parse(input)
  const doc = create({ version: '1.0', encoding: 'UTF-8' }).ele('CancelInvoice', {
    xmlns: F0501_NAMESPACE,
  })
  doc.ele('CancelInvoiceNumber').txt(v.CancelInvoiceNumber)
  doc.ele('InvoiceDate').txt(v.InvoiceDate)
  doc.ele('BuyerId').txt(v.BuyerId)
  doc.ele('SellerId').txt(v.SellerId)
  doc.ele('CancelDate').txt(v.CancelDate)
  doc.ele('CancelTime').txt(v.CancelTime)
  doc.ele('CancelReason').txt(v.CancelReason)
  if (v.ReturnTaxDocumentNumber) doc.ele('ReturnTaxDocumentNumber').txt(v.ReturnTaxDocumentNumber)
  if (v.Remark) doc.ele('Remark').txt(v.Remark)
  return doc.end({ prettyPrint: true })
}
