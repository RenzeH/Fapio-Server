/**
 * IBM zoned decimal（帶正負號的定長數字），營業稅媒體申報檔的金額欄位用這個編法。
 *
 * 末位數字會被換成一個英文字母或符號，同時表示「這一位的值」與「整個數的正負」：
 *   正數：0~9 → `{ A B C D E F G H I`
 *   負數：0~9 → `} J K L M N O P Q R`
 * 例如 `00000001000{` ＝ +10000，`000000000{` ＝ 0。
 */

const POSITIVE = '{ABCDEFGHI'
const NEGATIVE = '}JKLMNOPQR'

/** 數字 → zoned decimal 字串（width 是含末碼的總長度） */
export function encodeZoned(value: number, width: number): string {
  if (!Number.isFinite(value)) throw new Error(`不是有效數字：${value}`)
  const n = Math.round(value)
  const negative = n < 0
  const digits = String(Math.abs(n))
  if (digits.length > width) throw new Error(`${n} 超過 ${width} 位`)
  const padded = digits.padStart(width, '0')
  const head = padded.slice(0, -1)
  const lastDigit = Number(padded.slice(-1))
  const sign = negative ? NEGATIVE[lastDigit] : POSITIVE[lastDigit]
  return `${head}${sign}`
}

/** zoned decimal 字串 → 數字。末碼不是記號時，當成普通數字處理 */
export function decodeZoned(field: string): number {
  const s = field.trim()
  if (s === '') return 0
  const last = s.slice(-1)
  const head = s.slice(0, -1)
  const pos = POSITIVE.indexOf(last)
  if (pos >= 0) return Number(`${head}${pos}`)
  const neg = NEGATIVE.indexOf(last)
  if (neg >= 0) return -Number(`${head}${neg}`)
  const plain = Number(s)
  return Number.isFinite(plain) ? plain : 0
}
