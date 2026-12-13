import { create } from 'xmlbuilder2'
import { z } from 'zod'
import { ALLOWANCE_TYPE_SELLER } from './g0401.js'

export const G0501_NAMESPACE = 'urn:GEINV:eInvoiceMessage:G0501:4.1'

/**
 * G0501 平台存證作廢折讓證明單。
 * 折讓單開錯了就整張作廢再開一張新的（單號不可重複使用）。
 */
export const g0501Schema = z.object({
  CancelAllowanceNumber: z.string().min(1).max(16),
  /** 原折讓證明單日期 YYYYMMDD */
  AllowanceDate: z.string().regex(/^\d{8}$/),
  BuyerId: z.string().regex(/^(\d{8}|0{10})$/),
  SellerId: z.string().regex(/^\d{8}$/),
  /** 作廢日期 YYYYMMDD */
  CancelDate: z.string().regex(/^\d{8}$/),
  /** 作廢時間 HH:mm:ss */
  CancelTime: z.string().regex(/^\d{2}:\d{2}:\d{2}$/),
  CancelReason: z.string().min(1).max(20),
  Remark: z.string().max(200).optional(),
})
export type G0501Input = z.input<typeof g0501Schema>

export function buildG0501Xml(input: G0501Input): string {
  const v = g0501Schema.parse(input)
  const doc = create({ version: '1.0', encoding: 'UTF-8' }).ele('CancelAllowance', {
    xmlns: G0501_NAMESPACE,
  })
  doc.ele('CancelAllowanceNumber').txt(v.CancelAllowanceNumber)
  doc.ele('AllowanceType').txt(ALLOWANCE_TYPE_SELLER)
  doc.ele('AllowanceDate').txt(v.AllowanceDate)
  doc.ele('BuyerId').txt(v.BuyerId)
  doc.ele('SellerId').txt(v.SellerId)
  doc.ele('CancelDate').txt(v.CancelDate)
  doc.ele('CancelTime').txt(v.CancelTime)
  doc.ele('CancelReason').txt(v.CancelReason)
  if (v.Remark) doc.ele('Remark').txt(v.Remark)
  return doc.end({ prettyPrint: true })
}
