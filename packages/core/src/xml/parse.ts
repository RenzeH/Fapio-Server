import { convert } from 'xmlbuilder2'

/**
 * 解析平台下載回來的 MIG XML。
 *
 * 刻意寫得寬鬆：只挑我們要用的欄位，沒看過的欄位一律忽略。
 * 財政部改版時多半是加欄位，寬鬆解析才不會整批壞掉。
 */

type Node = Record<string, unknown>

/** XML 字串 → 普通物件（去掉 xmlns 之類的屬性） */
export function parseXml(xml: string): Node {
  const obj = convert(xml, { format: 'object' }) as Node
  return obj
}

/** 走訪巢狀物件；`a.b.c` 取值，取不到回 undefined */
export function pick(node: unknown, path: string): unknown {
  let cur: unknown = node
  for (const key of path.split('.')) {
    if (cur === null || typeof cur !== 'object') return undefined
    cur = (cur as Node)[key]
  }
  return cur
}

/** 取文字。XML 的元素可能是字串，也可能是 { '#': '值' } */
export function text(node: unknown, path: string): string | undefined {
  const v = pick(node, path)
  if (v === undefined || v === null) return undefined
  if (typeof v === 'string') return v.trim()
  if (typeof v === 'number') return String(v)
  if (typeof v === 'object' && '#' in (v as Node)) return String((v as Node)['#']).trim()
  return undefined
}

/** 取整數；空值或不是數字回 0 */
export function int(node: unknown, path: string): number {
  const t = text(node, path)
  if (t === undefined || t === '') return 0
  const n = Number(t)
  return Number.isFinite(n) ? Math.round(n) : 0
}

/** 取數字（可含小數） */
export function num(node: unknown, path: string): number {
  const t = text(node, path)
  if (t === undefined || t === '') return 0
  const n = Number(t)
  return Number.isFinite(n) ? n : 0
}

/**
 * 取陣列。XML 只有一個元素時解出來是物件而不是陣列，這裡統一成陣列。
 * 完全沒有就回空陣列。
 */
export function list(node: unknown, path: string): unknown[] {
  const v = pick(node, path)
  if (v === undefined || v === null) return []
  return Array.isArray(v) ? v : [v]
}

/** 找出根元素底下的內容（檔案根標籤名稱不固定時用） */
export function root(doc: Node, ...names: string[]): Node | undefined {
  for (const n of names) {
    const v = doc[n]
    if (v && typeof v === 'object') return v as Node
  }
  // 退而求其次：取第一個看起來像元素的鍵
  for (const [k, v] of Object.entries(doc)) {
    if (k.startsWith('?')) continue
    if (v && typeof v === 'object') return v as Node
  }
  return undefined
}
