import { describe, expect, it } from 'vitest'
import { buildF0501Xml, randomCode, taipeiDateTime } from '../index.js'

describe('F0501 作廢', () => {
  it('產生作廢 XML', () => {
    const xml = buildF0501Xml({
      CancelInvoiceNumber: 'AB12345711',
      InvoiceDate: '20260908',
      BuyerId: '87654322',
      SellerId: '12345675',
      CancelDate: '20260908',
      CancelTime: '16:20:00',
      CancelReason: '金額開錯',
    })
    expect(xml).toContain('<CancelInvoice xmlns="urn:GEINV:eInvoiceMessage:F0501:4.1">')
    expect(xml.indexOf('<CancelInvoiceNumber>')).toBeLessThan(xml.indexOf('<CancelReason>'))
  })
  it('作廢原因必填', () => {
    expect(() =>
      buildF0501Xml({
        CancelInvoiceNumber: 'AB12345711',
        InvoiceDate: '20260908',
        BuyerId: '0000000000',
        SellerId: '12345675',
        CancelDate: '20260908',
        CancelTime: '16:20:00',
        CancelReason: '',
      }),
    ).toThrow()
  })
})

describe('隨機碼與時間', () => {
  it('隨機碼 4 位數字', () => {
    for (let i = 0; i < 50; i++) expect(randomCode()).toMatch(/^\d{4}$/)
  })
  it('台北時間格式', () => {
    const { date, time } = taipeiDateTime(new Date('2026-09-08T07:47:12Z'))
    expect(date).toBe('20260908')
    expect(time).toBe('15:47:12')
  })
})
