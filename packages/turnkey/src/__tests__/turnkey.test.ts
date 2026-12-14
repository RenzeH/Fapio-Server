import { mkdtemp, readdir, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { downloadDir, readMessageLog, uploadDir, writeToTurnkeyDir } from '../index.js'

describe('writeToTurnkeyDir', () => {
  it('寫入後目錄裡只有正式檔，沒有 .tmp', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'fapio-tk-'))
    const path = await writeToTurnkeyDir(dir, 'F0401', 'AB12345713', '<Invoice/>')
    const files = await readdir(dir)
    expect(files).toHaveLength(1)
    expect(files[0]).toMatch(/^F0401_AB12345713_\d+\.xml$/)
    expect(await readFile(path, 'utf8')).toBe('<Invoice/>')
  })
})

describe('Turnkey 3.2 規定的目錄', () => {
  it('發票與折讓在 B2S 存證，空白字軌在平台訊息，下載檔在解開後的備份', () => {
    expect(uploadDir('/w', 'F0401')).toBe('/w/UpCast/B2SSTORAGE/F0401/SRC')
    expect(uploadDir('/w', 'G0501')).toBe('/w/UpCast/B2SSTORAGE/G0501/SRC')
    expect(uploadDir('/w', 'E0402')).toBe('/w/UpCast/B2PMESSAGE/E0402/SRC')
    expect(downloadDir('/w', 'E0504')).toBe('/w/Unpack/BAK/E0504')
  })
})

describe('readMessageLog', () => {
  const row = (invoice_identifier: string | null, status = 'C', message?: string) => ({
    seqno: 'QCE00001',
    subseqno: '00002',
    message_type: 'F0401',
    status,
    invoice_identifier,
    message_dts: '20261214142153129',
    errorcode: status === 'E' ? '-022' : null,
    message,
  })

  // 識別碼都是 Turnkey 3.2.2 實際寫出來的格式
  it('認得發票、折讓與各自的作廢', () => {
    expect(readMessageLog(row('F0401AB1234560020261214'))).toEqual({
      key: 'turnkey:20261214142153129:QCE00001-00002:C',
      number: 'AB12345600',
      kind: 'invoice',
      cancel: false,
      ok: true,
    })
    expect(readMessageLog(row('F0501AB1234560020261214'))).toMatchObject({ cancel: true })
    expect(readMessageLog(row('G0501567520261214000120261214'))).toMatchObject({
      number: '5675202612140001',
      kind: 'allowance',
      cancel: true,
    })
  })

  it('退件時取出代碼與原因；自己這一端的錯誤用 Turnkey 的錯誤碼', () => {
    expect(
      readMessageLog(row('F0401AB1234560020261214', 'E', '[E0301] 買方統編錯誤|AB12345600')),
    ).toMatchObject({ ok: false, code: 'E0301', description: '買方統編錯誤|AB12345600' })
    expect(
      readMessageLog(row('F0401AB1234560020261214', 'E', 'Validate message by xsd fail')),
    ).toMatchObject({ ok: false, code: '-022', description: 'Validate message by xsd fail' })
  })

  it('空白字軌、沒有識別碼、還在處理的都略過', () => {
    expect(readMessageLog(row('12345675-AB07'))).toBeNull()
    expect(readMessageLog(row(null))).toBeNull()
    expect(readMessageLog(row('F0401AB1234560020261214', 'P'))).toBeNull()
  })
})
