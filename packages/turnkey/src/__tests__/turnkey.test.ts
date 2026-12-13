import { mkdtemp, readdir, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseProcessResult, writeToTurnkeyDir } from '../index.js'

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

describe('parseProcessResult（合成範例，待真檔驗證）', () => {
  it('取出 MessageInfo.Id 與每筆 Result', () => {
    const xml = `<?xml version="1.0"?><ProcessResult><MessageInfo><Id>UUID-1</Id></MessageInfo>
      <Results><Result><Code>0</Code><Description>OK</Description><InvoiceNumber>AB12345713</InvoiceNumber><InvoiceDate>20260908</InvoiceDate></Result>
      <Result><Code>E0301</Code><Description>買方統編檢核錯誤</Description><InvoiceNumber>AB12345701</InvoiceNumber></Result></Results></ProcessResult>`
    const r = parseProcessResult(xml)
    expect(r).toHaveLength(2)
    expect(r[0]).toMatchObject({ messageId: 'UUID-1', invoiceNumber: 'AB12345713', ok: true })
    expect(r[1]).toMatchObject({ invoiceNumber: 'AB12345701', code: 'E0301', ok: false })
  })
})
