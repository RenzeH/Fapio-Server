/**
 * 財政部電子發票 MIG 4.1 型別（先做 P0 的 F0401 存證開立發票）。
 * 欄位名稱刻意對齊 MIG XML 的元素名，方便對照官方規格。
 */

/** 發票號碼：2 個大寫英文字母 + 8 位數字，例如 AB12345678 */
export type InvoiceNumber = string

/** 統一編號 8 碼；B2C 買方固定為 "0000000000"（10 個 0） */
export type TaxId = string

export const B2C_BUYER_IDENTIFIER = '0000000000'

/** 發票類別（InvoiceType）：07 一般稅額計算、08 特種稅額計算 */
export type InvoiceType = '07' | '08'

/** 課稅別（TaxType）：1 應稅、2 零稅率、3 免稅、4 應稅(特種稅率)、9 混合應稅與免稅或零稅率 */
export type TaxType = '1' | '2' | '3' | '4' | '9'

/** 載具類別：3J0002 手機條碼、CQ0001 自然人憑證、EG0001 悠遊卡等（依大平台公告） */
export type CarrierType = '3J0002' | 'CQ0001' | (string & {})

export interface Party {
  /** 統一編號（B2C 買方為 10 個 0） */
  Identifier: TaxId
  Name: string
  Address?: string
  PersonInCharge?: string
  TelephoneNumber?: string
  FacsimileNumber?: string
  EmailAddress?: string
  CustomerNumber?: string
  RoleRemark?: string
}

export interface Carrier {
  CarrierType: CarrierType
  /** 載具顯碼 id（明碼），例如手機條碼 /ABC+123 */
  CarrierId1: string
  /** 載具隱碼 id；手機條碼與 CarrierId1 相同 */
  CarrierId2: string
}

export interface ProductItem {
  Description: string
  Quantity: number
  Unit?: string
  UnitPrice: number
  /** 這一項的課稅別；沒給就跟整張發票一樣。XML 裡每一項都必須有 */
  TaxType?: Exclude<TaxType, '9'>
  /** 小計：Quantity × UnitPrice（含稅或未稅依 TaxType 與開立習慣，B2C 慣用含稅） */
  Amount: number
  SequenceNumber: number
  Remark?: string
  RelateNumber?: string
}

export interface F0401Main {
  InvoiceNumber: InvoiceNumber
  /** YYYYMMDD */
  InvoiceDate: string
  /** HH:mm:ss */
  InvoiceTime: string
  Seller: Party
  Buyer: Party
  /** 買受人自訂編號（選填） */
  BuyerRemark?: '1' | '2' | '3' | '4'
  MainRemark?: string
  /** 通關方式註記：1 非經海關出口、2 經海關出口（零稅率必填） */
  CustomsClearanceMark?: '1' | '2'
  Category?: string
  RelateNumber?: string
  InvoiceType: InvoiceType
  GroupMark?: string
  /** 捐贈註記：0 未捐贈、1 捐贈 */
  DonateMark: '0' | '1'
  Carrier?: Carrier
  /** 是否列印證明聯：Y／N */
  PrintMark: 'Y' | 'N'
  /** 捐贈碼（DonateMark=1 時必填） */
  NPOBAN?: string
  /** 隨機碼 4 位數字 */
  RandomNumber: string
  /** 零稅率原因 71～79（零稅率必填） */
  ZeroTaxRateReason?: string
  /** 銷售額（未稅）等金額欄位在 Amount 區塊 */
}

export interface F0401Amount {
  SalesAmount: number
  FreeTaxSalesAmount: number
  ZeroTaxSalesAmount: number
  TaxType: TaxType
  TaxRate: number
  TaxAmount: number
  TotalAmount: number
  DiscountAmount?: number
  OriginalCurrencyAmount?: number
  ExchangeRate?: number
  Currency?: string
}

export interface F0401Invoice {
  Main: F0401Main
  Details: ProductItem[]
  Amount: F0401Amount
}
