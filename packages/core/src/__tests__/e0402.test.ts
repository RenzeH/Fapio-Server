import { describe, expect, it } from 'vitest'
import { blankRanges, buildE0402Xml, pad8, periodYearMonth } from '../index.js'

describe('空白未使用區間', () => {
  it('全部沒用過就是一整段', () => {
    expect(blankRanges(1, 50, [])).toEqual([{ begin: 1, end: 50 }])
  })
  it('用掉中間會切成兩段', () => {
    expect(blankRanges(1, 10, [4, 5])).toEqual([
      { begin: 1, end: 3 },
      { begin: 6, end: 10 },
    ])
  })
  it('用到最後一號就沒有區間', () => {
    expect(blankRanges(1, 3, [1, 2, 3])).toEqual([])
  })
  it('頭尾各用掉一張', () => {
    expect(blankRanges(100, 105, [100, 105])).toEqual([{ begin: 101, end: 104 }])
  })
  it('範圍外的號碼不影響', () => {
    expect(blankRanges(10, 12, [1, 99])).toEqual([{ begin: 10, end: 12 }])
  })
})

describe('期別與補零', () => {
  it('西元換民國雙月期別', () => {
    expect(periodYearMonth(2026, 9)).toBe('11510')
    expect(periodYearMonth(2026, 10)).toBe('11510')
    expect(periodYearMonth(2026, 1)).toBe('11502')
    expect(periodYearMonth(2026, 12)).toBe('11512')
  })
  it('號碼補成 8 碼', () => {
    expect(pad8(12_345_600)).toBe('12345600')
    expect(pad8(49)).toBe('00000049')
  })
})

describe('E0402 空白未使用字軌號碼檔', () => {
  it('產生 XML', () => {
    const xml = buildE0402Xml({
      Main: {
        HeadBan: '12345675',
        BranchBan: '12345675',
        InvoiceType: '07',
        YearMonth: '11510',
        InvoiceTrack: 'AB',
      },
      Details: [{ InvoiceBeginNo: '12346600', InvoiceEndNo: '12347099' }],
    })
    expect(xml).toContain('<BranchTrackBlank xmlns="urn:GEINV:eInvoiceMessage:E0402:4.1">')
    expect(xml).toContain('<YearMonth>11510</YearMonth>')
    expect(xml).toContain('<BranchTrackBlankItem>')
  })
  it('期別只能是雙月', () => {
    expect(() =>
      buildE0402Xml({
        Main: {
          HeadBan: '12345675',
          BranchBan: '12345675',
          InvoiceType: '07',
          YearMonth: '11509',
          InvoiceTrack: 'AB',
        },
        Details: [{ InvoiceBeginNo: '12346600', InvoiceEndNo: '12347099' }],
      }),
    ).toThrow(/雙月/)
  })
  it('迄號不可小於起號', () => {
    expect(() =>
      buildE0402Xml({
        Main: {
          HeadBan: '12345675',
          BranchBan: '12345675',
          InvoiceType: '07',
          YearMonth: '11510',
          InvoiceTrack: 'AB',
        },
        Details: [{ InvoiceBeginNo: '12347099', InvoiceEndNo: '12346600' }],
      }),
    ).toThrow(/起號/)
  })
})
