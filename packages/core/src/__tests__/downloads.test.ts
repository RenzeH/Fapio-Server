import { describe, expect, it } from 'vitest'
import {
  decodeZoned,
  encodeZoned,
  messageTypeOf,
  parseE0501,
  parseE0502,
  parseE0503,
  parseE0504,
} from '../index.js'

describe('E0501 配號檔', () => {
  it('解析出字軌區間', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<InvoiceAssignNo xmlns="urn:GEINV:eInvoiceMessage:E0501:4.1">
  <Ban>12345675</Ban>
  <InvoiceType>07</InvoiceType>
  <YearMonth>11510</YearMonth>
  <InvoiceTrack>AB</InvoiceTrack>
  <InvoiceBeginNo>12345600</InvoiceBeginNo>
  <InvoiceEndNo>12345649</InvoiceEndNo>
  <InvoiceBooklet>1</InvoiceBooklet>
</InvoiceAssignNo>`
    const rows = parseE0501(xml)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      ban: '12345675',
      track: 'AB',
      beginNo: 12_345_600,
      endNo: 12_345_649,
      yearMonth: '11510',
    })
  })

  it('沒有字軌的檔案回空陣列，不會爆', () => {
    expect(parseE0501('<?xml version="1.0"?><InvoiceAssignNo></InvoiceAssignNo>')).toEqual([])
  })
})

describe('E0502 進項發票檔', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<Invoice xmlns="urn:GEINV:eInvoiceMessage:E0502:4.1">
  <Main>
    <InvoiceNumber>XY00000001</InvoiceNumber>
    <InvoiceDate>20260903</InvoiceDate>
    <InvoiceTime>10:30:00</InvoiceTime>
    <CurrentStatus>1</CurrentStatus>
    <SellerId>87654322</SellerId>
    <SellerName>範例科技有限公司</SellerName>
    <BuyerId>12345675</BuyerId>
  </Main>
  <Details>
    <ProductItem>
      <Description>雲端主機月租</Description>
      <Quantity>1</Quantity>
      <UnitPrice>2000</UnitPrice>
      <TaxType>1</TaxType>
      <Amount>2000</Amount>
      <SequenceNumber>1</SequenceNumber>
    </ProductItem>
  </Details>
  <Amount>
    <SalesAmount>2000</SalesAmount>
    <FreeTaxSalesAmount>0</FreeTaxSalesAmount>
    <ZeroTaxSalesAmount>0</ZeroTaxSalesAmount>
    <TaxType>1</TaxType>
    <TaxRate>0.05</TaxRate>
    <TaxAmount>100</TaxAmount>
    <TotalAmount>2100</TotalAmount>
  </Amount>
</Invoice>`

  it('抓得到賣方、金額與明細', () => {
    const rows = parseE0502(xml)
    expect(rows).toHaveLength(1)
    const inv = rows[0]
    expect(inv?.invoiceNumber).toBe('XY00000001')
    expect(inv?.sellerName).toBe('範例科技有限公司')
    expect(inv?.salesAmount).toBe(2000)
    expect(inv?.taxAmount).toBe(100)
    expect(inv?.items[0]?.description).toBe('雲端主機月租')
  })
})

describe('E0503 進項折讓檔', () => {
  it('抓得到原發票與金額', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<Allowance xmlns="urn:GEINV:eInvoiceMessage:E0503:4.1">
  <Main>
    <AllowanceNumber>9694202609200001</AllowanceNumber>
    <AllowanceDate>20260920</AllowanceDate>
    <CurrentStatus>1</CurrentStatus>
    <Seller><Identifier>87654322</Identifier><Name>範例科技</Name></Seller>
    <Buyer><Identifier>12345675</Identifier><Name>示範</Name></Buyer>
  </Main>
  <Details>
    <ProductItem>
      <OriginalInvoiceDate>20260903</OriginalInvoiceDate>
      <OriginalInvoiceNumber>XY00000001</OriginalInvoiceNumber>
      <OriginalDescription>雲端主機月租</OriginalDescription>
      <Quantity>1</Quantity>
      <UnitPrice>500</UnitPrice>
      <Amount>500</Amount>
      <Tax>25</Tax>
      <AllowanceSequenceNumber>1</AllowanceSequenceNumber>
      <TaxType>1</TaxType>
    </ProductItem>
  </Details>
  <Amount><TaxAmount>25</TaxAmount><TotalAmount>500</TotalAmount></Amount>
</Allowance>`
    const rows = parseE0503(xml)
    expect(rows[0]?.allowanceNumber).toBe('9694202609200001')
    expect(rows[0]?.sellerId).toBe('87654322')
    expect(rows[0]?.totalAmount).toBe(500)
    expect(rows[0]?.items[0]?.originalInvoiceNumber).toBe('XY00000001')
  })
})

describe('E0504 中獎清冊', () => {
  it('把字軌與號碼併成完整發票號碼', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<Award xmlns="urn:GEINV:eInvoiceMessage:E0504:4.1">
  <Main>
    <HeadBan>12345675</HeadBan>
    <YearMonth>11510</YearMonth>
    <AwardListType>1</AwardListType>
    <TotalRecordCnt>1</TotalRecordCnt>
    <TotalPrizeAmount>200</TotalPrizeAmount>
    <RecAwardBegin>1</RecAwardBegin>
    <RecAwardEnd>1</RecAwardEnd>
  </Main>
  <Details>
    <PrizeInvoice>
      <InvTrack>AB</InvTrack>
      <InvoiceNumber>12345601</InvoiceNumber>
      <InvoiceDate>20260905</InvoiceDate>
      <Seller>12345675</Seller>
      <BuyerId>0000000000</BuyerId>
      <TotalAmount>435</TotalAmount>
      <CarrierType>3J0002</CarrierType>
      <CarrierId1>/ABC+123</CarrierId1>
      <RandomNumber>4321</RandomNumber>
      <PrizeType>6</PrizeType>
      <PrizeAmount>200</PrizeAmount>
      <DepositMark>N</DepositMark>
      <RedeemDataType>1</RedeemDataType>
      <PrizeDataSource>1</PrizeDataSource>
      <PrintType>1</PrintType>
    </PrizeInvoice>
  </Details>
</Award>`
    const list = parseE0504(xml)
    expect(list?.totalPrizeAmount).toBe(200)
    expect(list?.prizes).toHaveLength(1)
    expect(list?.prizes[0]?.invoiceNumber).toBe('AB12345601')
    expect(list?.prizes[0]?.prizeAmount).toBe(200)
  })
})

describe('檔名認訊息類型', () => {
  it('認得四種', () => {
    expect(messageTypeOf('E0501_12345675_20260920.xml')).toBe('E0501')
    expect(messageTypeOf('e0504_x.xml')).toBe('E0504')
    expect(messageTypeOf('F0401_AB12345600_1.xml')).toBe(null)
  })
})

describe('zoned decimal（媒體申報檔的金額編碼）', () => {
  it('正數末碼換成記號', () => {
    expect(encodeZoned(0, 12)).toBe('00000000000{')
    expect(encodeZoned(10_000, 12)).toBe('00000001000{')
    expect(encodeZoned(1234, 9)).toBe('00000123D')
  })
  it('負數用另一組記號', () => {
    expect(encodeZoned(-1, 5)).toBe('0000J')
    expect(encodeZoned(-20, 5)).toBe('0002}')
  })
  it('解回來跟原數一樣', () => {
    for (const v of [0, 1, 9, 10, 4860, 152_300, -25, -1000]) {
      expect(decodeZoned(encodeZoned(v, 12))).toBe(v)
    }
  })
  it('位數不夠就報錯，不要偷偷截掉', () => {
    expect(() => encodeZoned(123_456, 4)).toThrow(/超過/)
  })
})
