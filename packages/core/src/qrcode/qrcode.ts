import { createCipheriv, createDecipheriv } from 'node:crypto'

/**
 * 電子發票證明聯二維條碼（財政部財政資訊中心「電子發票證明聯一維及二維條碼規格說明」v1.9）
 *
 * 左方 QR 前 77 碼固定：
 *   字軌號碼(10) 開立日期(7,民國YYYMMDD) 隨機碼(4) 銷售額(8,HEX) 總計額(8,HEX)
 *   買方統編(8) 賣方統編(8) 加密驗證資訊(24)
 * 之後每個欄位前面加 ":"：
 *   營業人自行使用區(10) : 二維條碼記載完整品目筆數 : 該張發票交易品目總筆數 : 中文編碼參數 : 品名:數量:單價 …
 * 左方放不下就接到右方，右方以 "**" 起頭。
 */

/** 規格第伍章參考原始碼寫死的 IV（RijndaelManaged，AES-128-CBC、PKCS#7） */
const QR_IV = Buffer.from('Dt8lyToo17X/XkXaQvihuA==', 'base64')

export const QR_SELF_USE_BLANK = '**********'
/** 中文編碼參數：0=Big5、1=UTF-8、2=Base64 */
export type QrChineseEncoding = '0' | '1' | '2'

export class QrKeyError extends Error {}

export function parseAesKey(hex: string): Buffer {
  const clean = hex.trim()
  if (!/^[0-9a-fA-F]{32}$/.test(clean))
    throw new QrKeyError('QR AES 金鑰必須是 32 個十六進位字元（AES-128）')
  return Buffer.from(clean, 'hex')
}

/** 加密驗證資訊(24)：發票字軌號碼(10) + 隨機碼(4) 以 AES-128-CBC 加密後 Base64 */
export function qrVerifyCode(invoiceNumber: string, randomCode: string, aesKeyHex: string): string {
  const key = parseAesKey(aesKeyHex)
  const plain = `${invoiceNumber}${randomCode}`
  if (plain.length !== 14) throw new QrKeyError('加密輸入必須是字軌 10 碼 + 隨機碼 4 碼')
  const cipher = createCipheriv('aes-128-cbc', key, QR_IV)
  return Buffer.concat([cipher.update(plain, 'latin1'), cipher.final()]).toString('base64')
}

/** 解回明碼，給自我驗證與測試用 */
export function qrVerifyDecode(base64: string, aesKeyHex: string): string {
  const d = createDecipheriv('aes-128-cbc', parseAesKey(aesKeyHex), QR_IV)
  return Buffer.concat([d.update(Buffer.from(base64, 'base64')), d.final()]).toString('latin1')
}

/** 西元 yyyyMMdd → 民國 YYYMMDD（7 碼） */
export function rocDate(invoiceDate: string): string {
  const y = Number(invoiceDate.slice(0, 4)) - 1911
  return `${String(y).padStart(3, '0')}${invoiceDate.slice(4, 8)}`
}

/** 金額轉 8 碼大寫十六進位，左補 0 */
export function hex8(n: number): string {
  if (!Number.isFinite(n) || n < 0) throw new QrKeyError('金額不能是負數')
  return Math.round(n).toString(16).toUpperCase().padStart(8, '0')
}

export interface QrItem {
  description: string
  quantity: number
  unitPrice: number
}

export interface QrInput {
  invoiceNumber: string
  /** 西元 yyyyMMdd */
  invoiceDate: string
  randomCode: string
  /** 未稅銷售額；買受人非營業人且無法分離稅項才填 0 */
  salesAmount: number
  totalAmount: number
  /** 買方統編；一般消費者填 00000000（8 碼，不是 MIG 的 10 碼） */
  buyerTaxId: string
  sellerTaxId: string
  items: QrItem[]
  aesKeyHex: string
  selfUse?: string
  encoding?: QrChineseEncoding
  /** 單邊 QR 的位元組上限，超過就往右邊放；再放不下就少記幾項 */
  maxBytes?: number
}

const bytes = (s: string) => Buffer.byteLength(s, 'utf8')

function normalizeBuyer(id: string): string {
  const t = (id ?? '').trim()
  if (!t || /^0+$/.test(t)) return '00000000'
  return t.padStart(8, '0').slice(-8)
}

function itemText(it: QrItem): string {
  // 品名不能有分隔符號 ":"
  const name = it.description.replace(/:/g, '：').trim()
  return `${name}:${trimNum(it.quantity)}:${trimNum(it.unitPrice)}`
}
function trimNum(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Number(n.toFixed(4)))
}

export interface QrPayload {
  left: string
  right: string
  /** 兩個條碼實際記了幾項 */
  recorded: number
  total: number
}

export function buildQrPayload(input: QrInput): QrPayload {
  const {
    invoiceNumber,
    invoiceDate,
    randomCode,
    salesAmount,
    totalAmount,
    sellerTaxId,
    items,
    aesKeyHex,
    selfUse = QR_SELF_USE_BLANK,
    encoding = '1',
    maxBytes = 180,
  } = input

  const buyer = normalizeBuyer(input.buyerTaxId)
  // B2B 的隨機碼依規格補充說明第 6 點用 4 位空白
  const rc = buyer === '00000000' ? randomCode : '    '
  const head =
    invoiceNumber +
    rocDate(invoiceDate) +
    rc +
    hex8(salesAmount) +
    hex8(totalAmount) +
    buyer +
    sellerTaxId +
    qrVerifyCode(invoiceNumber, rc, aesKeyHex)

  const texts = items.map(itemText)
  // 從全部品目往下試，找出兩個條碼塞得下的最多筆數
  for (let recorded = texts.length; ; recorded--) {
    const meta = `:${selfUse}:${recorded}:${texts.length}:${encoding}:`
    const chosen = texts.slice(0, recorded)
    let left = head + meta
    let right = '**'
    let overflow = false
    for (const t of chosen) {
      const piece = `${t}:`
      if (!overflow && bytes(left) + bytes(piece) <= maxBytes) left += piece
      else {
        overflow = true
        right += piece
      }
    }
    left = left.replace(/:$/, overflow ? ':' : '')
    right = right.replace(/:$/, '')
    if (recorded === 0 || (bytes(left) <= maxBytes && bytes(right) <= maxBytes)) {
      return { left, right: right === '**' ? '' : right, recorded, total: texts.length }
    }
  }
}
