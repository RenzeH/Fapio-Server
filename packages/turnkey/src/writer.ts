import { mkdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * 把 XML 寫進 Turnkey 的「上傳轉檔來源目錄」。
 * 先寫成 .tmp 再 rename：Turnkey 是用檔案監看的，直接寫可能被它抓到半截檔。
 * 檔名用 訊息類型_發票號碼_時間戳，方便人眼對照。
 */
export async function writeToTurnkeyDir(
  dir: string,
  messageType: 'F0401' | 'F0501' | 'F0701' | 'G0401' | 'G0501' | 'E0402',
  key: string,
  xml: string,
): Promise<string> {
  await mkdir(dir, { recursive: true })
  const name = `${messageType}_${key}_${Date.now()}.xml`
  const tmp = join(dir, `.${name}.tmp`)
  const final = join(dir, name)
  await writeFile(tmp, xml, 'utf8')
  await rename(tmp, final)
  return final
}
