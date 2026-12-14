# fapio Platform API

給外部系統（POS、電商、自家後台）用來開立與查詢發票的介面。

- 基底網址就是**你自己的伺服器**，例如 `https://invoice.your-company.tw`。沒有共用的雲端端點——每個營業人都是一台自己的機器。
- 所有請求走 HTTPS，用 `Authorization: Bearer <API 金鑰>` 驗證。
- 請求與回應都是 JSON（UTF-8）。金額一律整數（新台幣元），數量可帶小數。
- 版本前綴 `/v1`。破壞性變更會換前綴，不會就地改 `/v1` 的行為。

---

## 1. 先拿一把金鑰

金鑰**只能在伺服器本機建立**，遠端打管理端點會回 404（`ADMIN_ALLOW_REMOTE` 預設 false）。SSH 進你的機器：

```bash
curl -s -X POST http://127.0.0.1:3010/admin/api-keys \
  -H "x-admin-token: $(grep ^ADMIN_TOKEN= /srv/fapio/.env | cut -d= -f2-)" \
  -H 'content-type: application/json' \
  -d '{"name":"門市 POS","scopes":["invoice:write","invoice:read"],"rateLimitPerMinute":120}'
```

回應裡的 `key` **只會出現這一次**，格式是 `fap_live_…`（或 `fap_test_…`）。伺服器只存 SHA-256 雜湊，掉了就重建一把。

建議每個串接系統一把金鑰，權限給最小集合，並設定 `ipAllowlist` 限制來源。

| 權限 | 能做的事 |
| --- | --- |
| `invoice:write` | 開立、作廢 |
| `invoice:read` | 查詢單張、列表、統計 |
| `track:read` | 看字軌區段 |
| `track:write` | 新增字軌區段 |
| `settings:read` | 看賣方資料 |
| `settings:write` | 改賣方資料與 QRCode 金鑰。只給管理者用的 App，不要給 POS |

沒寫 `scopes` 時，預設給前四個。

## 2. 確認手上這把金鑰

```bash
curl -s https://invoice.your-company.tw/v1/me -H "Authorization: Bearer $KEY"
```

```json
{
  "key": {
    "name": "門市 POS",
    "prefix": "fap_live_abc12345",
    "scopes": ["invoice:write", "invoice:read"],
    "rateLimitPerMinute": 120,
    "expiresAt": null,
    "lastUsedAt": "2026-09-09T03:11:20.000Z",
    "createdAt": "2026-09-01T02:00:00.000Z"
  },
  "seller": { "taxId": "12345675", "name": "示範商店" },
  "server": { "version": "0.3.2", "qrSigning": true }
}
```

`server.qrSigning` 是 false 代表伺服器還沒設定財政部的 QRCode 加密金鑰，開出來的發票不會有 `qrLeft`／`qrRight`，證明聯上會標「QR 未簽章」。

## 3. 開一張發票

`POST /v1/invoices`　需要 `invoice:write`

**單價含稅**。伺服器會依 `taxType` 反推銷售額與稅額，並自動配一個沒用過的字軌號碼。

```bash
curl -s -X POST https://invoice.your-company.tw/v1/invoices \
  -H "Authorization: Bearer $KEY" \
  -H 'content-type: application/json' \
  -H "Idempotency-Key: pos-20260909-000187" \
  -d '{
    "buyer": { "identifier": "0000000000", "name": "" },
    "items": [
      { "description": "美式咖啡", "quantity": 2, "unit": "杯", "unitPrice": 80 },
      { "description": "肉桂捲", "quantity": 1, "unitPrice": 95 }
    ],
    "carrier": { "type": "3J0002", "id": "/ABC+123" },
    "taxType": "1"
  }'
```

| 欄位 | 必填 | 說明 |
| --- | --- | --- |
| `buyer.identifier` | 否 | 買方統編 8 碼；一般消費者填 `0000000000`（預設值） |
| `buyer.name` | B2B 必填 | 買方名稱，最長 60 字 |
| `buyer.email` | 否 | 買方信箱 |
| `items[].description` | 是 | 品名，1 到 500 字，不可含控制字元 |
| `items[].quantity` | 是 | 數量，大於 0 |
| `items[].unitPrice` | 是 | **含稅**單價 |
| `items[].unit` | 否 | 單位，最長 6 字 |
| `taxType` | 否 | `1` 應稅（預設）、`2` 零稅率、`3` 免稅 |
| `customsClearanceMark` | 零稅率必填 | 通關方式：`1` 非經海關出口、`2` 經海關出口 |
| `zeroTaxRateReason` | 零稅率必填 | 零稅率原因 `71` 到 `79`，對應營業稅法第 7 條第 1 到 9 款。例如 `71` 外銷貨物 |
| `carrier` | 否 | `{ type, id }`。手機條碼 `3J0002`、自然人憑證 `CQ0001` |
| `donate` | 否 | `{ npoban: "25885" }`，捐贈碼 3 到 7 位數字 |
| `print` | 否 | 是否列印證明聯。沒給的話，沒載具也沒捐贈就視為要列印 |
| `remark` | 否 | 備註 |

載具與捐贈不能同時給。捐贈的不能列印；存進載具的也不能列印，只有買方是公司而且用手機條碼時例外。

回應 `201`：

```json
{
  "number": "AB12345678",
  "status": "queued",
  "period": "2026-09",
  "randomCode": "6307",
  "invoiceDate": "20260909",
  "invoiceTime": "14:22:31",
  "issuedAt": "2026-09-09T06:22:31.000Z",
  "buyer": { "identifier": "0000000000", "name": "" },
  "carrier": { "type": "3J0002", "id": "/ABC+123" },
  "npoban": null,
  "printMark": "N",
  "taxType": "1",
  "amounts": { "sales": 243, "tax": 12, "total": 255, "freeTax": 0, "zeroTax": 0 },
  "items": [ { "seq": 1, "description": "美式咖啡", "quantity": 2, "unit": "杯", "unitPrice": 80, "amount": 160 } ],
  "qrLeft": "AB123456781150909630700000…",
  "qrRight": "**肉桂捲:1:95",
  "voidReason": null,
  "voidedAt": null,
  "resultCode": null,
  "resultMessage": null
}
```

`status` 的意思：

| 值 | 意思 |
| --- | --- |
| `issued` | 已配號、已存檔，但 XML 還沒寫進 Turnkey 目錄（伺服器每分鐘自動補寫） |
| `queued` | XML 已就位，等 Turnkey 下一班上傳 |
| `uploaded` | 大平台已收下 |
| `failed` | 大平台退件，看 `resultCode`／`resultMessage` |
| `voided` | 已作廢 |

**證明聯要印什麼**：`qrLeft`／`qrRight` 直接當兩個 QR 的內容；一維條碼是「民國年期別(5)＋發票號碼(10)＋隨機碼(4)」，用 Code 39。

### 重送不會重複開票

帶 `Idempotency-Key`（8 到 128 個英數字、底線或減號）。同一把金鑰用同一個 key 再送一次，回的是原本那張，並多一個 `"replayed": true`，不會再燒一個號碼。若 key 相同但內容不同，回 `422 idempotency_conflict`。

網路逾時、POS 重試、使用者連點兩次都靠這個擋。**建議每一筆交易都帶**，用你自己的訂單編號即可。

## 4. 作廢

`POST /v1/invoices/{number}/void`　需要 `invoice:write`

```bash
curl -s -X POST https://invoice.your-company.tw/v1/invoices/AB12345678/void \
  -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
  -d '{"reason":"客人取消"}'
```

`reason` 必填，1 到 20 字。還沒被 Turnkey 取走就直接撤回檔案；已經上傳的會送 F0501 作廢訊息。只能作廢本期發票。

## 折讓證明單

發生銷貨退回、掉換貨物或折讓時開立。**跨期也可以**（作廢只能作廢本期，跨期更正就是走這裡）。
依 MIG 4.1（統一發票使用辦法第 20 條之 1），折讓證明單只能由賣方開立，我們產的是 G0401／G0501。

### 開立折讓

`POST /v1/allowances`　需要 `invoice:write`

```bash
curl -s -X POST https://invoice.your-company.tw/v1/allowances \
  -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
  -d '{
    "items": [
      { "invoiceNumber": "AB12345711", "seq": 1, "totalIncludingTax": 420 }
    ]
  }'
```

| 欄位 | 必填 | 說明 |
| --- | --- | --- |
| `items[].invoiceNumber` | ✔ | 原發票號碼。一張折讓單可以折多張發票，但**買方必須是同一個** |
| `items[].seq` |  | 原發票明細的排列序號。帶了就沿用那一列的品名與單價 |
| `items[].amount` |  | **不含稅**金額（MIG 的 Amount 是不含稅之進貨額） |
| `items[].totalIncludingTax` |  | 含稅金額，伺服器幫你反推未稅與稅額。與 `amount` 二擇一 |
| `items[].description` / `quantity` / `unit` / `unitPrice` |  | 不給就從原明細帶 |
| `allowanceDate` |  | 預設今天。**不能早於原發票開立日** |
| `buyerName` |  | 預設沿用原發票；B2C 沒有買方名稱時填「消費者」 |

跟開立發票一樣可以帶 `Idempotency-Key`，重送會回原本那張，不會折兩次。**建議每次都帶**。

折讓單號由伺服器配：`賣方統編後 4 碼 + YYYYMMDD + 4 碼流水`（16 碼，規格要求跨年不得重複）。

**會被擋下來的情況**：找不到原發票（404）、原發票已作廢（409 `invoice_voided`）、
折讓日期早於原發票（400）、累計折讓金額超過原發票未稅金額（409 `exceeds_invoice`）、
一張折讓單對到不同買方（400）。賣方地址沒設定也會擋（MIG 規定折讓單的賣方地址必填）。

### 查詢

`GET /v1/allowances?status=&period=&q=&limit=&cursor=`　需要 `invoice:read`
（`q` 可以用折讓單號、買方、**原發票號碼**搜尋）

`GET /v1/allowances/{number}`　需要 `invoice:read`（帶傳輸紀錄）

### 作廢折讓

`POST /v1/allowances/{number}/void`　需要 `invoice:write`，body `{"reason":"金額打錯"}`

還躺在 Turnkey 來源目錄就直接把檔案撤掉；已經被取走才送 G0501。
作廢掉的折讓不算進累計額度，可以重開。

## 5. 查詢

```bash
# 單張
curl -s https://invoice.your-company.tw/v1/invoices/AB12345678 -H "Authorization: Bearer $KEY"

# 列表：可帶 status、period、q（號碼／買方／統編／載具）、limit（1-200，預設 30）、cursor
curl -s "https://invoice.your-company.tw/v1/invoices?status=failed&limit=50" -H "Authorization: Bearer $KEY"

# 本期統計
curl -s https://invoice.your-company.tw/v1/stats/overview -H "Authorization: Bearer $KEY"
```

列表回 `{ "data": [...], "nextCursor": "…" }`，把 `nextCursor` 當 `cursor` 帶回去就是下一頁，為 `null` 代表沒了。

## 6. 字軌

```bash
curl -s https://invoice.your-company.tw/v1/tracks -H "Authorization: Bearer $KEY"          # track:read

curl -s -X POST https://invoice.your-company.tw/v1/tracks \
  -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
  -d '{"prefix":"AB","start":12345600,"end":12346099,"period":"2026-09"}'                  # track:write
```

字軌用完會開不出發票（`409 track_exhausted`），記得先配下一段。

## 7. 錯誤

錯誤一律是 `{ "error": "代碼", "message": "中文說明" }`，並帶 `x-request-id` 供追查。欄位格式錯誤（`invalid_request`）另外有 `field`，例如 `items.0.quantity`。

| HTTP | `error` | 意思 |
| --- | --- | --- |
| 400 | `invalid_request` | 欄位格式不對（統編檢核碼、載具、數量…），看 `message` 與 `field` |
| 400 | `bad_request` | 內容不是合法的 JSON |
| 400 | `invalid_invoice` | 內容不符 MIG 規格（訊息會說哪裡） |
| 400 | `zero_amount` | 總金額必須大於 0 |
| 400 | `buyer_name_required` | B2B 沒給買方名稱 |
| 400 | `carrier_and_donate` | 載具與捐贈同時給 |
| 400 | `carrier_and_print`、`donate_and_print` | 存載具或捐贈的發票又要求列印 |
| 401 | `unauthorized` | 沒帶金鑰、格式不對、金鑰無效或已撤銷 |
| 403 | `forbidden` | 金鑰沒有該權限，或來源 IP 不在允許清單 |
| 404 | `not_found` | 查不到這張發票 |
| 409 | `track_exhausted` | 本期沒有可用字軌 |
| 409 | `seller_address_required` | 還沒填公司地址，財政部規定發票要有 |
| 409 | `already_voided` | 已經作廢過 |
| 422 | `idempotency_conflict` | 同一個 Idempotency-Key 但內容不同 |
| 429 | `rate_limited` | 超過這把金鑰的每分鐘上限，看 `retry-after` |
| 429 | `too_many_failures` | 同一 IP 驗證失敗太多次，鎖 15 分鐘 |
| 500 | `internal` | 伺服器錯誤，把 `requestId` 給我們 |

429 一律等 `retry-after` 秒再重試；5xx 用指數退避，並**帶著同一個 Idempotency-Key**重試，不會重複開票。

## 8. 限制

| 項目 | 值 |
| --- | --- |
| 每把金鑰每分鐘請求數 | 建立時設定，預設 120 |
| 每個來源 IP 每分鐘請求數 | 300 |
| 請求 body 上限 | 256 KB |
| 單張發票品項數 | 999 |
| 單張發票金額上限 | 20 億 |

## 9. 沒有 webhook（現在）

上傳結果由伺服器每分鐘讀取 Turnkey 的處理紀錄後寫回 `status`，失敗時 `resultCode` 與 `resultMessage` 有原因。要知道結果就查那張發票，或列表過濾 `status=failed`。真的需要推播再說，我們會加。

## 10. 伺服器設定與狀態（App 也用這兩個）

`GET /v1/settings`（`settings:read`）回賣方資料與「有沒有設定 QRCode 金鑰」，**永遠不回金鑰本身**。
`PATCH /v1/settings`（`settings:write`）改賣方名稱、統編、負責人、地址、email 與 QRCode 金鑰；帶空字串代表清掉覆寫、退回 `.env` 的值。統編會驗檢核碼。

資料庫的值蓋過環境變數，改完立刻對下一張發票生效，不用重開容器。**預設金鑰沒有 settings 權限**——POS 那種金鑰不該能改賣方是誰，要給就在建金鑰時明講。

```bash
curl -s -X PATCH https://invoice.your-company.tw/v1/settings \
  -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
  -d '{"sellerPersonInCharge":"王小明"}'
```

`GET /v1/server/status`（`invoice:read`）回版本、資料庫大小與最大的幾張表、磁碟總量與剩餘、Turnkey 來源目錄還積著幾個 XML、上一次成功上傳的時間，以及各狀態的發票張數。適合放進你自己的監控，或做一個運維面板。

## 11. 健康檢查

`GET /health` 不需要金鑰，回 `{"status":"ok","db":"ok","version":"0.3.2"}`。適合放進你的監控。

## 期末、平台下載檔與申報

### 空白未使用字軌（E0402）

`POST /v1/periods/{period}/blank-tracks?dryRun=1`　需要 `track:write`

`period` 是期首月（例如 `2026-09`）。`dryRun=1` 只回這一期還有哪些號碼沒用，不產檔；
拿掉 `dryRun` 才會把 E0402 寫進 Turnkey 來源目錄。**次期 10 日前要上傳**，
同一期重傳平台以後傳的為準，所以可以重複產。

### 匯入平台配號檔（E0501）

`POST /v1/tracks/import`　需要 `track:write`，body `{"xml":"<InvoiceAssignNo>…"}`
會自動建好字軌區段；同一段配號重複匯入會跳過。

### 讀取平台送來的檔案

`POST /v1/downloads/sync`　需要 `invoice:write`

平常每小時自動做一次，要馬上看到才需要呼叫。把 Turnkey 下載並解開的 E0501 配號、E0502 進項發票、E0503 進項折讓、
E0504 中獎清冊吃進資料庫，處理完的檔案改名加 `.done`（重掃不會重複匯入）。

### 進項與中獎

| 端點 | 說明 |
| --- | --- |
| `GET /v1/incoming/invoices?period=` | 進項發票（含明細） |
| `PATCH /v1/incoming/invoices/{number}` | `{"deductible":false}` 標成不可扣抵（交際應酬之類） |
| `GET /v1/incoming/allowances?period=` | 進項折讓 |
| `GET /v1/prizes?yearMonth=` | 中獎清冊 |
| `POST /v1/prizes/{number}/notified` | `{"prizeType":"6"}` 標記已通知買方（我們不主動寄信） |

### 401 試算

`GET /v1/tax/vat/{period}`　需要 `invoice:read`

銷項來自你自己開的發票與折讓，進項來自平台下載的檔。回應包含淨銷售額、銷項稅額、
進項可扣抵金額與稅額、本期應納稅額或累積留抵，以及對不上時的 `warnings`。

`PATCH /v1/tax/vat/{period}`　需要 `invoice:write`
填我們拿不到的數字：`previousCredit`（上期累積留抵）、`otherPurchase` 與 `otherPurchaseTax`
（收據、海關代徵這類非電子發票的可扣抵進項）、`nonDeductible`。

> **媒體申報檔（`統編.TET_U` 401 申報書、`統編.TXT` 進銷項明細）還沒做。**
> 那 112 欄的逐欄定義沒有公開對照表，沒有官方文件或檢核程式驗證之前，
> 產一個填錯格子的申報檔比不產更危險。Fapio 也不代傳、不代報 ——
> 上傳要用工商憑證登入財政部電子申報繳稅服務網。
