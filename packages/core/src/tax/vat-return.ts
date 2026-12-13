/**
 * 401 營業稅試算（專營應稅的營業人）。
 *
 * 這裡只做「算出來」——算出這一期銷項多少、進項多少、要繳多少或留抵多少。
 * **產生媒體申報檔（統編.TET_U，112 欄）目前沒有做**：那 112 欄的逐欄定義沒有公開對照表，
 * 沒有官方文件或檢核程式驗證之前，產一個看起來對、其實填錯格子的申報檔比不產更危險。
 * 相關規劃見 docs/功能規劃-折讓與期末作業.md。
 */

/** 稅率固定 5%（加值型營業稅一般稅額計算） */
export const VAT_RATE = 0.05

export interface VatInput {
  /** 期別，以期首月表示，例如 2026-09 代表 9–10 月那一期 */
  period: string
  /** 銷項：應稅銷售額（不含稅）與稅額 */
  sales: { taxable: number; taxableTax: number; zeroRate: number; exempt: number }
  /** 銷項折讓（沖減銷售額與稅額），未稅金額與稅額 */
  salesAllowance: { taxable: number; taxableTax: number; zeroRate: number; exempt: number }
  /** 進項：可扣抵的（未稅）與稅額。分成「用於應稅」與「不可扣抵」 */
  purchases: { deductible: number; deductibleTax: number; nonDeductible: number }
  /** 進項折讓（沖減進項與其稅額） */
  purchaseAllowance: { deductible: number; deductibleTax: number }
  /** 上期累積留抵稅額 */
  previousCredit: number
  /** 本期應退稅額的限額計算用：固定資產進項稅額（選填） */
  fixedAssetTax?: number
}

export interface VatResult {
  period: string
  /** 銷項：扣掉折讓之後的淨額 */
  netSales: { taxable: number; zeroRate: number; exempt: number; total: number }
  /** 銷項稅額（淨） */
  outputTax: number
  /** 進項可扣抵金額與稅額（淨） */
  netPurchases: { deductible: number; nonDeductible: number }
  inputTax: number
  /** 銷項稅額 − 進項稅額 */
  balance: number
  /** 本期應納稅額（要繳的錢），沒有就是 0 */
  taxDue: number
  /** 本期累積留抵稅額（可以留到下期扣），沒有就是 0 */
  creditCarried: number
  /** 提醒：算出來與輸入對不上的地方 */
  warnings: string[]
}

function round(n: number): number {
  return Math.round(n)
}

/**
 * 算這一期要繳多少。
 *
 * 規則：銷項稅額 −（進項稅額 ＋ 上期累積留抵）＞ 0 就要繳，否則差額留到下期。
 * 稅額一律取整數（營業稅法第 14 條：尾數不滿一元四捨五入）。
 */
export function computeVatReturn(input: VatInput): VatResult {
  const warnings: string[] = []

  const taxable = input.sales.taxable - input.salesAllowance.taxable
  const zeroRate = input.sales.zeroRate - input.salesAllowance.zeroRate
  const exempt = input.sales.exempt - input.salesAllowance.exempt
  const outputTax = round(input.sales.taxableTax - input.salesAllowance.taxableTax)

  const deductible = input.purchases.deductible - input.purchaseAllowance.deductible
  const inputTax = round(input.purchases.deductibleTax - input.purchaseAllowance.deductibleTax)

  if (taxable < 0) warnings.push('應稅銷售額扣掉折讓之後是負數，檢查折讓是不是重複計入')
  if (deductible < 0) warnings.push('進項金額扣掉折讓之後是負數，檢查進項折讓')
  const expected = round(taxable * VAT_RATE)
  if (Math.abs(expected - outputTax) > Math.max(2, Math.ceil(taxable * 0.0005)))
    warnings.push(`銷項稅額 ${outputTax} 與銷售額推算的 ${expected} 差距較大，值得核對`)

  const balance = outputTax - inputTax
  const afterCredit = balance - input.previousCredit
  const taxDue = afterCredit > 0 ? afterCredit : 0
  const creditCarried = afterCredit < 0 ? -afterCredit : 0

  return {
    period: input.period,
    netSales: { taxable, zeroRate, exempt, total: taxable + zeroRate + exempt },
    outputTax,
    netPurchases: { deductible, nonDeductible: input.purchases.nonDeductible },
    inputTax,
    balance,
    taxDue,
    creditCarried,
    warnings,
  }
}

/**
 * 期別換算：西元年月 → 401 的「所屬年月」（民國年＋雙月，5 碼）。
 * 例如 2026-09／2026-10 都屬於 11510 這一期。
 */
export function vatPeriodCode(period: string): string {
  const [y, m] = period.split('-').map(Number)
  if (!y || !m) throw new Error(`期別格式不對：${period}`)
  const roc = y - 1911
  const even = m % 2 === 0 ? m : m + 1
  return `${String(roc).padStart(3, '0')}${String(even).padStart(2, '0')}`
}
