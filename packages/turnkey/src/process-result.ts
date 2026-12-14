import { XMLParser } from 'fast-xml-parser'

/**
 * 大平台回的 ProcessResult（經 Turnkey 解簽後放在 Unpack/BAK/ProcessResult）。
 * 手冊只說明它含 MessageInfo.Id 與 Result（錯誤代碼、說明、發票號碼、日期），
 * 沒給完整 XSD，所以這裡用寬鬆解析：找得到的欄位就取，取不到就留空。
 * ⚠️ 拿到真實檔案後要用真檔補測試、修正欄位路徑。
 */
export interface ProcessResultEntry {
  messageId?: string
  invoiceNumber?: string
  /** 折讓證明單的結果才有 */
  allowanceNumber?: string
  /** 結果裡用的是作廢訊息的欄位（CancelInvoiceNumber／CancelAllowanceNumber） */
  cancel: boolean
  invoiceDate?: string
  code?: string
  description?: string
  ok: boolean
}

// 一律當文字：折讓單號是 16 碼純數字，轉成數值會失準，開頭的 0 也會不見
const parser = new XMLParser({ ignoreAttributes: false, trimValues: true, parseTagValue: false })

function walk(
  node: unknown,
  visit: (key: string, value: unknown, parent: Record<string, unknown>) => void,
) {
  if (!node || typeof node !== 'object') return
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    visit(k, v, node as Record<string, unknown>)
    if (v && typeof v === 'object') walk(v, visit)
  }
}

const pick = (o: Record<string, unknown>, ...keys: string[]): string | undefined => {
  for (const k of keys) {
    const v = o[k]
    if (typeof v === 'string' || typeof v === 'number') return String(v)
  }
  return undefined
}

export function parseProcessResult(xml: string): ProcessResultEntry[] {
  const doc = parser.parse(xml) as Record<string, unknown>
  let messageId: string | undefined
  const results: ProcessResultEntry[] = []
  walk(doc, (key, value) => {
    if (key === 'MessageInfo' && value && typeof value === 'object')
      messageId = pick(value as Record<string, unknown>, 'Id', 'ID', 'MessageId') ?? messageId
    if (key === 'Result' && value && typeof value === 'object') {
      const list = Array.isArray(value) ? value : [value]
      for (const r of list as Record<string, unknown>[]) {
        const code = pick(r, 'Code', 'ResultCode', 'ErrorCode', 'StatusCode')
        const description = pick(r, 'Description', 'Message', 'Desc', 'ErrorMessage')
        results.push({
          messageId,
          invoiceNumber: pick(r, 'InvoiceNumber', 'CancelInvoiceNumber'),
          allowanceNumber: pick(r, 'AllowanceNumber', 'CancelAllowanceNumber'),
          cancel: pick(r, 'CancelInvoiceNumber', 'CancelAllowanceNumber') !== undefined,
          invoiceDate: pick(r, 'InvoiceDate'),
          code,
          description,
          ok: code === undefined || /^(0+|C0?)$/i.test(code),
        })
      }
    }
  })
  return results
}
