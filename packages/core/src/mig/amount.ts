import type { F0401Amount, ProductItem, TaxType } from './types.js'

export const DEFAULT_TAX_RATE = 0.05

/** 四捨五入到整數（台灣發票金額為整數元） */
export function roundTwd(n: number): number {
  return Math.round(n + Number.EPSILON)
}

/**
 * 由含稅明細計算 F0401 的 Amount 區塊（B2C 常見做法：明細金額含稅，稅額反推）。
 * 應稅：SalesAmount = 含稅總額 ÷ 1.05 四捨五入，TaxAmount = 總額 − SalesAmount。
 */
export function computeAmountFromTaxIncluded(
  items: ProductItem[],
  taxType: TaxType = '1',
  taxRate: number = DEFAULT_TAX_RATE,
): F0401Amount {
  const total = roundTwd(items.reduce((s, i) => s + i.Amount, 0))
  if (taxType === '1') {
    const sales = roundTwd(total / (1 + taxRate))
    return {
      SalesAmount: sales,
      FreeTaxSalesAmount: 0,
      ZeroTaxSalesAmount: 0,
      TaxType: taxType,
      TaxRate: taxRate,
      TaxAmount: total - sales,
      TotalAmount: total,
    }
  }
  if (taxType === '2') {
    return {
      SalesAmount: 0,
      FreeTaxSalesAmount: 0,
      ZeroTaxSalesAmount: total,
      TaxType: taxType,
      TaxRate: 0,
      TaxAmount: 0,
      TotalAmount: total,
    }
  }
  if (taxType === '3') {
    return {
      SalesAmount: 0,
      FreeTaxSalesAmount: total,
      ZeroTaxSalesAmount: 0,
      TaxType: taxType,
      TaxRate: 0,
      TaxAmount: 0,
      TotalAmount: total,
    }
  }
  throw new Error(`尚未支援的課稅別：${taxType}`)
}

/** 由數量與單價補齊明細的 Amount 與 SequenceNumber */
export function normalizeItems(
  items: Array<Omit<ProductItem, 'Amount' | 'SequenceNumber'> & { Amount?: number }>,
): ProductItem[] {
  return items.map((it, idx) => ({
    ...it,
    Amount: it.Amount ?? roundTwd(it.Quantity * it.UnitPrice),
    SequenceNumber: idx + 1,
  }))
}
