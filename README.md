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

需要一台有固定 IP 的 Linux 機器與 Docker。Intel／AMD（amd64）與 ARM（arm64）都可以，Docker 會自動選對的版本。

```bash
git clone https://github.com/RenzeH/Fapio-Server fapio
cd fapio/deploy
sudo mkdir -p /srv/fapio/turnkey /srv/fapio/turnkey-work /srv/fapio/certs
sudo chown -R 1000:1000 /srv/fapio/turnkey-work
install -m 600 .env.example .env     # 再填入每一個空白欄位
docker compose up -d postgres api
curl http://127.0.0.1:3010/health
```

Turnkey 的設定、軟體憑證與驗測，見 https://fapio.juyue.tw/docs/self-host/ 。API 說明見 `docs/API.md`，安全問題見 `SECURITY.md`。

## 開發

Node 24、pnpm。整合測試需要一個空的 PostgreSQL，名稱請用測試專用的（測試會清空資料）。

```bash
pnpm install && pnpm build
export TEST_DATABASE_URL=postgres://fapio:fapio@127.0.0.1:5432/fapio_test DATABASE_URL=$TEST_DATABASE_URL
pnpm --filter @fapio/db exec prisma migrate deploy
pnpm test
```
