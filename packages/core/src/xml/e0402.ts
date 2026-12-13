import { create } from 'xmlbuilder2'
import { z } from 'zod'

export const E0402_NAMESPACE = 'urn:GEINV:eInvoiceMessage:E0402:4.1'

/**
 * E0402 空白未使用字軌號碼檔。
 *
 * 期末沒用完的號碼要在**次期 10 日前**上傳給平台，不是「作廢發票」——
 * F0501 是作廢已經開出去的發票，兩件事不要混。
 *
 * 同一期重複或重疊上傳時，平台會**以後傳的為準**並移除重疊的舊資料，
 * 所以重傳是安全的（可以整期重產一次蓋掉）。
 */
export const e0402Schema = z
  .object({
    Main: z.object({
      /** 總機構統編；沒有分支機構時與 BranchBan 相同 */
      HeadBan: z.string().regex(/^\d{8}$/),
      BranchBan: z.string().regex(/^\d{8}$/),
      /** 07 一般稅額、08 特種稅額 */
      InvoiceType: z.enum(['07', '08']),
      /** 民國年 + 雙月，5 碼，例如 11510 代表 115 年 9–10 月 */
      YearMonth: z.string().regex(/^\d{3}(02|04|06|08|10|12)$/, '期別僅能填雙月，例如 11510'),
      InvoiceTrack: z.string().regex(/^[A-Z]{2}$/, '字軌為 2 碼大寫英文'),
    }),
    /** 未使用的號碼區間；同一字軌可以有多段 */
    Details: z
      .array(
        z.object({
          InvoiceBeginNo: z.string().regex(/^\d{8}$/),
          InvoiceEndNo: z.string().regex(/^\d{8}$/),
        }),
      )
      .min(1)
      .max(10000),
  })
  .superRefine((v, ctx) => {
    v.Details.forEach((d, i) => {
      if (Number(d.InvoiceEndNo) < Number(d.InvoiceBeginNo))
        ctx.addIssue({ code: 'custom', path: ['Details', i], message: '迄號不可小於起號' })
    })
  })

export type E0402Input = z.input<typeof e0402Schema>

export function buildE0402Xml(input: E0402Input): string {
  const v = e0402Schema.parse(input)
  const doc = create({ version: '1.0', encoding: 'UTF-8' }).ele('BranchTrackBlank', {
    xmlns: E0402_NAMESPACE,
  })
  const main = doc.ele('Main')
  main.ele('HeadBan').txt(v.Main.HeadBan)
  main.ele('BranchBan').txt(v.Main.BranchBan)
  main.ele('InvoiceType').txt(v.Main.InvoiceType)
  main.ele('YearMonth').txt(v.Main.YearMonth)
  main.ele('InvoiceTrack').txt(v.Main.InvoiceTrack)
  const details = doc.ele('Details')
  for (const d of v.Details) {
    const item = details.ele('BranchTrackBlankItem')
    item.ele('InvoiceBeginNo').txt(d.InvoiceBeginNo)
    item.ele('InvoiceEndNo').txt(d.InvoiceEndNo)
  }
  return doc.end({ prettyPrint: true })
}

/**
 * 把「一段字軌 + 已經用掉的號碼」算成連續的未使用區間。
 *
 * 用掉的定義是「這個號碼再也不能開了」：已開立、已上傳、已作廢都算用掉；
 * 作廢的號碼不能重複使用，所以也不會出現在空白未使用清單裡。
 */
export function blankRanges(
  start: number,
  end: number,
  usedNumbers: Iterable<number>,
): Array<{ begin: number; end: number }> {
  const used = new Set<number>()
  for (const n of usedNumbers) if (n >= start && n <= end) used.add(n)
  const ranges: Array<{ begin: number; end: number }> = []
  let begin: number | null = null
  for (let n = start; n <= end; n++) {
    if (used.has(n)) {
      if (begin !== null) {
        ranges.push({ begin, end: n - 1 })
        begin = null
      }
    } else if (begin === null) {
      begin = n
    }
  }
  if (begin !== null) ranges.push({ begin, end })
  return ranges
}

/** 8 碼補零，配合 InvoiceBeginNo／InvoiceEndNo 的格式 */
export function pad8(n: number): string {
  return String(n).padStart(8, '0')
}

/**
 * 民國年雙月期別：給一個西元年月（1-12），回傳它所屬的期別，例如 2026-09 → "11510"。
 */
export function periodYearMonth(year: number, month: number): string {
  const roc = year - 1911
  const even = month % 2 === 0 ? month : month + 1
  return `${String(roc).padStart(3, '0')}${String(even).padStart(2, '0')}`
}
