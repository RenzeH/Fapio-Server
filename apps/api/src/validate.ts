import { zValidator } from '@hono/zod-validator'
import { type ZodType, z } from 'zod'

// zod 內建的訊息預設是英文；這些會直接顯示在 App 上
z.config(z.locales.zhTW())

const LABELS: Record<string, string> = {
  buyer: '買方',
  identifier: '統一編號',
  name: '名稱',
  email: 'Email',
  description: '品名',
  quantity: '數量',
  unit: '單位',
  unitPrice: '單價',
  carrier: '載具',
  donate: '捐贈',
  npoban: '捐贈碼',
  taxType: '課稅別',
  remark: '備註',
  reason: '原因',
  amount: '金額',
  totalIncludingTax: '含稅金額',
  invoiceNumber: '發票號碼',
  allowanceDate: '折讓日期',
  buyerName: '買方名稱',
  period: '期別',
  prefix: '字軌',
  start: '起號',
  end: '迄號',
  sellerName: '賣方名稱',
  sellerTaxId: '賣方統編',
  sellerAddress: '賣方地址',
  sellerPersonInCharge: '負責人',
  sellerEmail: '賣方 Email',
  qrAesKey: 'QRCode 金鑰',
}

/** ['items', 0, 'unitPrice'] → 「第 1 項單價」 */
function fieldLabel(path: PropertyKey[]): string {
  return path
    .filter((p, i) => !(p === 'items' && i < path.length - 1))
    .map((p) => (typeof p === 'number' ? `第 ${p + 1} 項` : (LABELS[String(p)] ?? String(p))))
    .join('')
}

/** 欄位檢查。失敗時跟其他錯誤同一個格式：{ error, message }，另附 field 給程式判斷 */
export function validate<T extends ZodType, Target extends 'json' | 'query'>(
  target: Target,
  schema: T,
) {
  return zValidator(target, schema, (r, c) => {
    if (r.success) return
    const issue = r.error.issues[0]
    const path = issue?.path ?? []
    const label = fieldLabel(path)
    return c.json(
      {
        error: 'invalid_request',
        message: `${label ? `${label}：` : ''}${issue?.message ?? '內容格式不對'}`,
        field: path.join('.') || null,
      },
      400,
    )
  })
}
