import { int, list, num, parseXml, root, text } from './parse.js'

/**
 * 平台下載回來的四種檔案（E0501 配號、E0502 進項發票、E0503 進項折讓、E0504 中獎清冊）。
 *
 * 這四種都是「平台 → 營業人」方向，Turnkey 會把檔案放進下載目錄，我們只負責讀。
 * 解析一律寬鬆：抓得到的欄位就用，抓不到就給預設值，不認識的欄位忽略。
 */

// ---- E0501 營業人電子發票配號檔 ----

export interface AssignedTrack {
  /** 營業人統編 */
  ban: string
  /** 07 一般稅額、08 特種稅額 */
  invoiceType: string
  /** 民國年＋雙月，例如 11510 */
  yearMonth: string
  /** 字軌兩碼大寫英文 */
  track: string
  /** 起號（8 碼數字，轉成整數） */
  beginNo: number
  /** 迄號 */
  endNo: number
  /** 本組數 */
  booklet: number
}

export function parseE0501(xml: string): AssignedTrack[] {
  const doc = parseXml(xml)
  const r = root(doc, 'InvoiceAssignNo', 'InvoiceAssignNoList')
  if (!r) return []
  // 一個檔可能只有一組，也可能是多組包在一層底下
  const groups = Array.isArray(r) ? r : [r]
  const out: AssignedTrack[] = []
  for (const g of groups) {
    const nested = list(g, 'InvoiceAssignNo')
    const rows = nested.length > 0 ? nested : [g]
    for (const row of rows) {
      const track = text(row, 'InvoiceTrack')
      if (!track) continue
      const yearMonth = text(row, 'YearMonth') ?? ''
      const beginNo = int(row, 'InvoiceBeginNo')
      const endNo = int(row, 'InvoiceEndNo')
      // 這些值之後會變成檔名與迴圈上限，格式不對就整份退回
      if (!/^[A-Z]{2}$/.test(track)) throw new Error('配號檔的字軌不是兩個大寫英文字母')
      if (!/^\d{3}(02|04|06|08|10|12)$/.test(yearMonth)) throw new Error('配號檔的期別格式不對')
      if (beginNo < 0 || endNo > 99_999_999 || endNo < beginNo || endNo - beginNo >= 1_000_000)
        throw new Error('配號檔的號碼範圍不對')
      out.push({
        ban: text(row, 'Ban') ?? '',
        invoiceType: text(row, 'InvoiceType') ?? '07',
        yearMonth,
        track,
        beginNo,
        endNo,
        booklet: int(row, 'InvoiceBooklet'),
      })
    }
  }
  return out
}

// ---- E0502 營業人進項存證發票檔 ----

export interface IncomingInvoice {
  invoiceNumber: string
  invoiceDate: string
  invoiceTime?: string
  /** 平台上的現況（開立、作廢…），原樣保留 */
  currentStatus: string
  sellerId: string
  sellerName?: string
  buyerId: string
  taxType: string
  salesAmount: number
  freeTaxSalesAmount: number
  zeroTaxSalesAmount: number
  taxAmount: number
  totalAmount: number
  items: Array<{
    seq: number
    description: string
    quantity: number
    unit?: string
    unitPrice: number
    amount: number
    taxType?: string
  }>
}

function invoiceFrom(node: unknown): IncomingInvoice | null {
  const number = text(node, 'Main.InvoiceNumber')
  if (!number) return null
  return {
    invoiceNumber: number,
    invoiceDate: text(node, 'Main.InvoiceDate') ?? '',
    invoiceTime: text(node, 'Main.InvoiceTime'),
    currentStatus: text(node, 'Main.CurrentStatus') ?? '',
    sellerId: text(node, 'Main.SellerId') ?? '',
    sellerName: text(node, 'Main.SellerName'),
    buyerId: text(node, 'Main.BuyerId') ?? '',
    taxType: text(node, 'Amount.TaxType') ?? '1',
    salesAmount: int(node, 'Amount.SalesAmount'),
    freeTaxSalesAmount: int(node, 'Amount.FreeTaxSalesAmount'),
    zeroTaxSalesAmount: int(node, 'Amount.ZeroTaxSalesAmount'),
    taxAmount: int(node, 'Amount.TaxAmount'),
    totalAmount: int(node, 'Amount.TotalAmount'),
    items: list(node, 'Details.ProductItem').map((it, i) => ({
      seq: int(it, 'SequenceNumber') || i + 1,
      description: text(it, 'Description') ?? '',
      quantity: num(it, 'Quantity'),
      unit: text(it, 'Unit'),
      unitPrice: num(it, 'UnitPrice'),
      amount: int(it, 'Amount'),
      taxType: text(it, 'TaxType'),
    })),
  }
}

export function parseE0502(xml: string): IncomingInvoice[] {
  const doc = parseXml(xml)
  const r = root(doc, 'Invoice', 'InvoiceList', 'Invoices')
  if (!r) return []
  const nested = list(r, 'Invoice')
  const rows = nested.length > 0 ? nested : [r]
  return rows.map(invoiceFrom).filter((x): x is IncomingInvoice => x !== null)
}

// ---- E0503 營業人進項存證折讓單檔 ----

export interface IncomingAllowance {
  allowanceNumber: string
  allowanceDate: string
  currentStatus: string
  sellerId: string
  buyerId: string
  taxAmount: number
  totalAmount: number
  items: Array<{
    seq: number
    originalInvoiceNumber: string
    originalInvoiceDate: string
    description: string
    quantity: number
    unitPrice: number
    amount: number
    tax: number
    taxType?: string
  }>
}

function allowanceFrom(node: unknown): IncomingAllowance | null {
  const number = text(node, 'Main.AllowanceNumber')
  if (!number) return null
  return {
    allowanceNumber: number,
    allowanceDate: text(node, 'Main.AllowanceDate') ?? '',
    currentStatus: text(node, 'Main.CurrentStatus') ?? '',
    sellerId: text(node, 'Main.Seller.Identifier') ?? text(node, 'Main.SellerId') ?? '',
    buyerId: text(node, 'Main.Buyer.Identifier') ?? text(node, 'Main.BuyerId') ?? '',
    taxAmount: int(node, 'Amount.TaxAmount'),
    totalAmount: int(node, 'Amount.TotalAmount'),
    items: list(node, 'Details.ProductItem').map((it, i) => ({
      seq: int(it, 'AllowanceSequenceNumber') || i + 1,
      originalInvoiceNumber: text(it, 'OriginalInvoiceNumber') ?? '',
      originalInvoiceDate: text(it, 'OriginalInvoiceDate') ?? '',
      description: text(it, 'OriginalDescription') ?? '',
      quantity: num(it, 'Quantity'),
      unitPrice: num(it, 'UnitPrice'),
      amount: int(it, 'Amount'),
      tax: int(it, 'Tax'),
      taxType: text(it, 'TaxType'),
    })),
  }
}

export function parseE0503(xml: string): IncomingAllowance[] {
  const doc = parseXml(xml)
  const r = root(doc, 'Allowance', 'AllowanceList', 'Allowances')
  if (!r) return []
  const nested = list(r, 'Allowance')
  const rows = nested.length > 0 ? nested : [r]
  return rows.map(allowanceFrom).filter((x): x is IncomingAllowance => x !== null)
}

// ---- E0504 中獎清冊資料檔 ----

export interface PrizeList {
  /** 總機構統編 */
  headBan: string
  /** 中獎期別（民國年＋雙月） */
  yearMonth: string
  /** 清冊類別 */
  listType: string
  totalCount: number
  totalPrizeAmount: number
  prizes: Prize[]
}

export interface Prize {
  invoiceNumber: string
  invoiceDate: string
  invoiceTime?: string
  sellerId: string
  buyerId: string
  totalAmount: number
  carrierType?: string
  carrierId1?: string
  randomNumber?: string
  /** 獎別（特別獎、特獎、頭獎…原樣保留代碼） */
  prizeType: string
  prizeAmount: number
  /** 是否已匯入帳戶／兌獎狀態相關旗標 */
  depositMark?: string
  printType?: string
}

export function parseE0504(xml: string): PrizeList | null {
  const doc = parseXml(xml)
  const r = root(doc, 'Award', 'AwardList')
  if (!r) return null
  return {
    headBan: text(r, 'Main.HeadBan') ?? '',
    yearMonth: text(r, 'Main.YearMonth') ?? '',
    listType: text(r, 'Main.AwardListType') ?? '',
    totalCount: int(r, 'Main.TotalRecordCnt'),
    totalPrizeAmount: int(r, 'Main.TotalPrizeAmount'),
    prizes: list(r, 'Details.PrizeInvoice').map((p) => ({
      invoiceNumber: `${text(p, 'InvTrack') ?? ''}${text(p, 'InvoiceNumber') ?? ''}`,
      invoiceDate: text(p, 'InvoiceDate') ?? '',
      invoiceTime: text(p, 'InvoiceTime'),
      sellerId: text(p, 'Seller') ?? '',
      buyerId: text(p, 'BuyerId') ?? '',
      totalAmount: int(p, 'TotalAmount'),
      carrierType: text(p, 'CarrierType'),
      carrierId1: text(p, 'CarrierId1'),
      randomNumber: text(p, 'RandomNumber'),
      prizeType: text(p, 'PrizeType') ?? '',
      prizeAmount: int(p, 'PrizeAmount'),
      depositMark: text(p, 'DepositMark'),
      printType: text(p, 'PrintType'),
    })),
  }
}

/**
 * 認檔案：Turnkey 下載目錄裡的檔名前綴就是訊息代號。
 * 認不出來回 null，呼叫端就跳過。
 */
export function messageTypeOf(fileName: string): 'E0501' | 'E0502' | 'E0503' | 'E0504' | null {
  const m = /^(E0501|E0502|E0503|E0504)/i.exec(fileName)
  return m?.[1] ? (m[1].toUpperCase() as 'E0501') : null
}
