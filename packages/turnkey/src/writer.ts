import { mkdir, readdir, rename, writeFile } from 'node:fs/promises'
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

/** 來源目錄裡有沒有這一張還沒被 Turnkey 取走的檔；目錄不存在或讀不到就當作沒有 */
export async function findInTurnkeyDir(
  dir: string,
  messageType: string,
  key: string,
): Promise<string | null> {
  const names = await readdir(dir).catch(() => [] as string[])
  const name = names.find((n) => n.startsWith(`${messageType}_${key}_`) && n.endsWith('.xml'))
  return name ? join(dir, name) : null
}
