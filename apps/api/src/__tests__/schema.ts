import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { validateXML } from 'xmllint-wasm'

const XSD = join(import.meta.dirname, 'xsd')

/** 用財政部 MIG 4.1 的 XSD 驗證，回傳錯誤訊息；空陣列＝合格 */
export async function schemaErrors(type: string, xml: string): Promise<string[]> {
  const [schema, common] = await Promise.all([
    readFile(join(XSD, 'v41', `${type}.xsd`), 'utf8'),
    readFile(join(XSD, 'common', 'GenericType_4.0.xsd'), 'utf8'),
  ])
  // 官方 E0402.xsd 的欄位名多了一個空格（" BranchBan"），Turnkey 用的 Java 會自動忽略
  const fixed = schema
    .replace('name=" BranchBan"', 'name="BranchBan"')
    .replace('../common/GenericType_4.0.xsd', 'generic.xsd')
  const r = await validateXML({
    xml: [{ fileName: 'message.xml', contents: xml }],
    schema: [{ fileName: 'message.xsd', contents: fixed }],
    preload: [{ fileName: 'generic.xsd', contents: common }],
  })
  return r.errors.map((e) => e.message)
}
