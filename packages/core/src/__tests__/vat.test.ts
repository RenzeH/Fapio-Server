import { describe, expect, it } from 'vitest'
import { computeVatReturn, vatPeriodCode } from '../index.js'

const base = {
  period: '2026-09',
  sales: { taxable: 0, taxableTax: 0, zeroRate: 0, exempt: 0 },
  salesAllowance: { taxable: 0, taxableTax: 0, zeroRate: 0, exempt: 0 },
  purchases: { deductible: 0, deductibleTax: 0, nonDeductible: 0 },
  purchaseAllowance: { deductible: 0, deductibleTax: 0 },
  previousCredit: 0,
}

describe('401 試算', () => {
  it('銷項大於進項就是要繳稅', () => {
    const r = computeVatReturn({
      ...base,
      sales: { taxable: 100_000, taxableTax: 5000, zeroRate: 0, exempt: 0 },
      purchases: { deductible: 40_000, deductibleTax: 2000, nonDeductible: 0 },
    })
    expect(r.outputTax).toBe(5000)
    expect(r.inputTax).toBe(2000)
    expect(r.taxDue).toBe(3000)
    expect(r.creditCarried).toBe(0)
    expect(r.warnings).toEqual([])
  })

  it('進項大於銷項就留抵到下期', () => {
    const r = computeVatReturn({
      ...base,
      sales: { taxable: 10_000, taxableTax: 500, zeroRate: 0, exempt: 0 },
      purchases: { deductible: 40_000, deductibleTax: 2000, nonDeductible: 0 },
    })
    expect(r.taxDue).toBe(0)
    expect(r.creditCarried).toBe(1500)
  })

  it('上期留抵先扣掉', () => {
    const r = computeVatReturn({
      ...base,
      sales: { taxable: 100_000, taxableTax: 5000, zeroRate: 0, exempt: 0 },
      purchases: { deductible: 40_000, deductibleTax: 2000, nonDeductible: 0 },
      previousCredit: 4000,
    })
    expect(r.taxDue).toBe(0)
    expect(r.creditCarried).toBe(1000)
  })

  it('折讓會沖減銷項與進項', () => {
    const r = computeVatReturn({
      ...base,
      sales: { taxable: 100_000, taxableTax: 5000, zeroRate: 0, exempt: 0 },
      salesAllowance: { taxable: 20_000, taxableTax: 1000, zeroRate: 0, exempt: 0 },
      purchases: { deductible: 40_000, deductibleTax: 2000, nonDeductible: 0 },
      purchaseAllowance: { deductible: 10_000, deductibleTax: 500 },
    })
    expect(r.netSales.taxable).toBe(80_000)
    expect(r.outputTax).toBe(4000)
    expect(r.netPurchases.deductible).toBe(30_000)
    expect(r.inputTax).toBe(1500)
    expect(r.taxDue).toBe(2500)
  })

  it('銷項稅額跟銷售額對不上會提醒', () => {
    const r = computeVatReturn({
      ...base,
      sales: { taxable: 100_000, taxableTax: 3000, zeroRate: 0, exempt: 0 },
    })
    expect(r.warnings.join()).toMatch(/銷項稅額/)
  })

  it('零稅率與免稅不課銷項稅', () => {
    const r = computeVatReturn({
      ...base,
      sales: { taxable: 0, taxableTax: 0, zeroRate: 50_000, exempt: 10_000 },
    })
    expect(r.outputTax).toBe(0)
    expect(r.netSales.total).toBe(60_000)
    expect(r.taxDue).toBe(0)
  })
})

describe('期別代碼', () => {
  it('西元換民國雙月', () => {
    expect(vatPeriodCode('2026-09')).toBe('11510')
    expect(vatPeriodCode('2026-10')).toBe('11510')
    expect(vatPeriodCode('2026-01')).toBe('11502')
  })
})
