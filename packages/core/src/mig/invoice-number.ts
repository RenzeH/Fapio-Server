const INVOICE_NUMBER_RE = /^[A-Z]{2}\d{8}$/

/** 發票號碼是否符合「2 英文字母 + 8 數字」 */
export function isValidInvoiceNumber(value: string): boolean {
  return INVOICE_NUMBER_RE.test(value)
}

/**
 * 產生一組字軌的所有號碼。
 * 財政部以 50 號為一組配號：起始尾數 00 或 50、結束尾數 49 或 99。
 */
export function expandTrackRange(prefix: string, start: number, end: number): string[] {
  if (!/^[A-Z]{2}$/.test(prefix)) throw new Error(`字軌字母不合法：${prefix}`)
  if (!Number.isInteger(start) || !Number.isInteger(end)) throw new Error('起迄號必須是整數')
  if (start < 0 || end > 99_999_999 || start > end) throw new Error(`起迄號不合法：${start}-${end}`)
  if (start % 50 !== 0) throw new Error(`起始號尾數必須是 00 或 50：${start}`)
  if (end % 50 !== 49) throw new Error(`結束號尾數必須是 49 或 99：${end}`)
  const out: string[] = []
  for (let n = start; n <= end; n++) out.push(`${prefix}${String(n).padStart(8, '0')}`)
  return out
}

/**
 * 發票期別：奇數月為一期（1-2 月、3-4 月 …），回傳如 "2026-05"（以期首月表示）。
 */
export function invoicePeriod(date: Date): string {
  const y = date.getFullYear()
  const m = date.getMonth() + 1
  const first = m % 2 === 1 ? m : m - 1
  return `${y}-${String(first).padStart(2, '0')}`
}
