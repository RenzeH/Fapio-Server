# Fapio 伺服器

自己架的台灣電子發票伺服器：開立、作廢、折讓、字軌、期末與申報試算，遵循財政部 MIG 4.1，對接 Turnkey 3.2。

發票、憑證與字軌都在你自己的機器上。官網與 App：https://fapio.juyue.tw

## 授權

原始碼公開，採 Business Source License 1.1（見 `LICENSE`）。

- 可以：為自己的公司架設、修改、正式使用，不用付費。
- 不可以：拿去賣、代管、放進你提供給別人的產品，或收費幫別人架設。需要的話請聯絡 hello@juyue.tw。
- 每個版本公開滿四年後轉為 MIT。

Fapio 的名稱與標誌屬於 JUYUE, LLC，不在授權範圍內。

## 架設

照步驟做的教學在官網，從安裝到向財政部申請都有：

- Mac mini：https://fapio.juyue.tw/docs/self-host-mac/
- AWS 或其他 Linux 主機：https://fapio.juyue.tw/docs/self-host/

需要固定 IP 與 Docker。Intel／AMD（amd64）與 ARM（arm64）都可以，Docker 會自動選對的版本。

`deploy/` 裡的程式，Mac 與 Linux 共用：

| 指令 | 做什麼 |
| --- | --- |
| `bash mac/install.sh` | 在 Mac 上安裝（Linux 請把 `.env.example` 複製成 `.env` 來填） |
| `bash new-key.sh 名稱` | 建一把 App 用的金鑰；`bash keys.sh` 看列表或停用 |
| `bash turnkey.sh` | 下載並安裝財政部 Turnkey |
| `bash backup.sh`、`bash restore.sh 備份檔` | 備份與還原，也用來搬到新機器 |
| `bash update.sh` | 先備份，再更新到新版 |

API 說明見 `docs/API.md`，安全問題見 `SECURITY.md`。

發票格式與 Turnkey 3.2.2 的檢查、轉檔都實際跑過；真正送到財政部要先申請開通 IP，上線前請做完平台測試區的自行檢測。

## 開發

Node 24、pnpm。整合測試需要一個空的 PostgreSQL，名稱請用測試專用的（測試會清空資料）。

```bash
pnpm install && pnpm build
export TEST_DATABASE_URL=postgres://fapio:fapio@127.0.0.1:5432/fapio_test DATABASE_URL=$TEST_DATABASE_URL
pnpm --filter @fapio/db exec prisma migrate deploy
pnpm test
```
