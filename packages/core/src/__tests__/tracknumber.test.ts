import { describe, expect, it } from 'vitest'
import {
  canTransition,
  expandTrackRange,
  invoicePeriod,
  isValidInvoiceNumber,
  transition,
} from '../index.js'

describe('發票號碼與字軌', () => {
  it('格式檢查', () => {
    expect(isValidInvoiceNumber('AB12345678')).toBe(true)
    expect(isValidInvoiceNumber('ab12345678')).toBe(false)
    expect(isValidInvoiceNumber('AB1234567')).toBe(false)
  })
  it('50 號一組展開', () => {
    const list = expandTrackRange('AB', 12345600, 12345649)
    expect(list).toHaveLength(50)
    expect(list[0]).toBe('AB12345600')
    expect(list[49]).toBe('AB12345649')
  })
  it('起迄尾數不對就拒絕', () => {
    expect(() => expandTrackRange('AB', 12345601, 12345649)).toThrow(/起始號/)
    expect(() => expandTrackRange('AB', 12345600, 12345650)).toThrow(/結束號/)
  })
  it('期別：奇數月起算', () => {
    expect(invoicePeriod(new Date(2026, 5, 15))).toBe('2026-05') // 6 月屬 5-6 月期
    expect(invoicePeriod(new Date(2026, 0, 1))).toBe('2026-01')
  })
})

describe('字軌狀態機', () => {
  it('正常路徑', () => {
    let s = transition('unused', 'allocated')
    s = transition(s, 'issued')
    s = transition(s, 'uploaded')
    expect(transition(s, 'voided')).toBe('voided')
  })
  it('不可跳步', () => {
    expect(canTransition('unused', 'issued')).toBe(false)
    expect(() => transition('allocated', 'uploaded')).toThrow(/不可/)
    expect(() => transition('voided', 'unused')).toThrow()
  })
})
