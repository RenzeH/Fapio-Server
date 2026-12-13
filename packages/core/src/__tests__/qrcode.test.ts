import { describe, expect, it } from 'vitest'
import { buildQrPayload, hex8, qrVerifyCode, qrVerifyDecode, rocDate } from '../qrcode/qrcode.js'

// 測試用金鑰（不是任何真實金鑰）
const KEY = '11223344556677889900AABBCCDDEEFF'

describe('QRCode 加密驗證資訊', () => {
  it('AES-128-CBC 加規格 IV，出來剛好 24 碼 Base64', () => {
    const v = qrVerifyCode('AB11223344', '9999', KEY)
    expect(v).toHaveLength(24)
    expect(v.endsWith('==')).toBe(true)
  })

  it('解回來就是字軌 10 碼加隨機碼 4 碼', () => {
    expect(qrVerifyDecode(qrVerifyCode('AB11223344', '9999', KEY), KEY)).toBe('AB112233449999')
  })

  it('和 openssl 算出來一樣（跨實作核對）', async () => {
    const { execFileSync } = await import('node:child_process')
    // IV 來自規格參考原始碼 Dt8lyToo17X/XkXaQvihuA==
    const iv = Buffer.from('Dt8lyToo17X/XkXaQvihuA==', 'base64').toString('hex')
    const out = execFileSync(
      'sh',
      ['-c', `printf 'AB112233449999' | openssl enc -aes-128-cbc -K ${KEY} -iv ${iv} -base64 -A`],
      { encoding: 'utf8' },
    ).trim()
    expect(qrVerifyCode('AB11223344', '9999', KEY)).toBe(out)
  })

  it('金鑰格式不對就丟錯，不會默默算出垃圾', () => {
    expect(() => qrVerifyCode('AB11223344', '9999', 'not-a-key')).toThrow()
  })
})

describe('欄位格式', () => {
  it('民國日期 7 碼', () => {
    expect(rocDate('20260908')).toBe('1150908')
    expect(rocDate('20150523')).toBe('1040523')
  })
  it('金額 8 碼十六進位', () => {
    expect(hex8(324)).toBe('00000144')
    expect(hex8(340)).toBe('00000154')
    expect(hex8(0)).toBe('00000000')
  })
})

describe('左右條碼組裝', () => {
  const base = {
    invoiceNumber: 'AB11223344',
    invoiceDate: '20150523',
    randomCode: '9999',
    salesAmount: 324,
    totalAmount: 340,
    buyerTaxId: '0000000000',
    sellerTaxId: '01234567',
    aesKeyHex: KEY,
    encoding: '0' as const,
  }

  it('前 77 碼照規格排（比對規格第 8 頁範例的固定欄位）', () => {
    const { left } = buildQrPayload({
      ...base,
      items: [{ description: '乾電池', quantity: 1, unitPrice: 105 }],
    })
    expect(left.slice(0, 53)).toBe('AB112233441040523999900000144000001540000000001234567')
    expect(left.slice(53, 77)).toHaveLength(24)
    expect(left.slice(77)).toMatch(/^:\*{10}:1:1:0:乾電池:1:105$/)
  })

  it('放不下的品目接到右邊，右邊以 ** 起頭', () => {
    const items = Array.from({ length: 12 }, (_, i) => ({
      description: `商品名稱有點長第${i + 1}項`,
      quantity: 1,
      unitPrice: 100 + i,
    }))
    const { left, right, recorded, total } = buildQrPayload({ ...base, items })
    expect(right.startsWith('**')).toBe(true)
    expect(Buffer.byteLength(left, 'utf8')).toBeLessThanOrEqual(180)
    expect(Buffer.byteLength(right, 'utf8')).toBeLessThanOrEqual(180)
    expect(total).toBe(12)
    expect(recorded).toBeLessThanOrEqual(12)
    // 記載筆數欄位要跟實際記的一致
    expect(left.split(':')[2]).toBe(String(recorded))
    expect(left.split(':')[3]).toBe('12')
  })

  it('買方是營業人時隨機碼用 4 位空白，統編照填', () => {
    const { left } = buildQrPayload({
      ...base,
      buyerTaxId: '87654322',
      items: [{ description: '顧問費', quantity: 1, unitPrice: 3150 }],
    })
    expect(left.slice(17, 21)).toBe('    ')
    expect(left.slice(37, 45)).toBe('87654322')
    expect(qrVerifyDecode(left.slice(53, 77), KEY)).toBe('AB11223344    ')
  })

  it('品名裡的冒號會換掉，不會破壞欄位', () => {
    const { left } = buildQrPayload({
      ...base,
      items: [{ description: '套餐:大份', quantity: 1, unitPrice: 100 }],
    })
    expect(left.slice(77)).toBe(':**********:1:1:0:套餐：大份:1:100')
  })
})
