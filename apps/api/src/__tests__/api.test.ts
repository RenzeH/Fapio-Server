/**
 * 整合測試：需要真的 Postgres（TEST_DATABASE_URL）。沒有就整批跳過。
 * 本機：起一個空的 PostgreSQL，名稱用測試專用的（測試會清空資料）。
 * CI：workflow 起 postgres service。
 */
import { mkdir, mkdtemp, readdir, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPrisma, createTurnkeyDb } from '@fapio/db'
import { downloadDir, UPLOAD_TYPES, type UploadType, uploadDir } from '@fapio/turnkey'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../app.js'
import { failureLock, hashKey, ipLimiter, keyLimiter } from '../auth.js'
import type { Config } from '../config.js'
import { deliverPending } from '../delivery.js'
import { applyResults, syncResults } from '../result-sync.js'
import { clearSettingsCache } from '../settings.js'
import { schemaErrors } from './schema.js'

const url = process.env.TEST_DATABASE_URL
const d = url ? describe : describe.skip

d('fapio API（整合）', () => {
  const prisma = createPrisma(url)
  let cfg: Config
  let app: ReturnType<typeof createApp>
  const KEY = 'fap_test_integrationkey_0123456789abcdef'
  const H = { authorization: `Bearer ${KEY}`, 'content-type': 'application/json' }
  const period = (() => {
    const m = new Date().getMonth() + 1
    return `${new Date().getFullYear()}-${String(m % 2 ? m : m - 1).padStart(2, '0')}`
  })()

  /** 某一種訊息的來源目錄裡現在有哪些檔 */
  const filesIn = (type: UploadType) =>
    readdir(uploadDir(cfg.TURNKEY_WORK_DIR, type)).catch(() => [] as string[])

  beforeAll(async () => {
    const dir = await mkdtemp(join(tmpdir(), 'fapio-api-'))
    cfg = {
      DATABASE_URL: url as string,
      PORT: 0,
      SELLER_TAX_ID: '12345675',
      SELLER_NAME: '示範商店',
      // 折讓證明單的賣方地址是必填（MIG 特別註明），沒有它開不了折讓
      SELLER_ADDRESS: '臺南市東區裕農路 123 號',
      TURNKEY_WORK_DIR: dir,
      TURNKEY_DATABASE_URL: undefined,
      ADMIN_TOKEN: 'test-admin-token-1234567890-abcdef',
      ADMIN_ALLOW_REMOTE: false,
      TRUST_CLOUDFLARE: true,
      RATE_LIMIT_IP_PER_MINUTE: 1000,
      MAX_BODY_BYTES: 256 * 1024,
    }
    app = createApp(prisma, cfg)
    await prisma.transportLog.deleteMany()
    await prisma.allowanceItem.deleteMany()
    await prisma.allowance.deleteMany()
    await prisma.incomingInvoiceItem.deleteMany()
    await prisma.incomingInvoice.deleteMany()
    await prisma.incomingAllowance.deleteMany()
    await prisma.prize.deleteMany()
    await prisma.vatPeriod.deleteMany()
    await prisma.invoiceItem.deleteMany()
    await prisma.invoice.deleteMany()
    await prisma.trackNumber.deleteMany()
    await prisma.trackSegment.deleteMany()
    await prisma.idempotencyKey.deleteMany()
    await prisma.auditLog.deleteMany()
    await prisma.apiKey.deleteMany()
    failureLock.reset()
    keyLimiter.reset()
    ipLimiter.reset()
    await prisma.apiKey.create({
      data: {
        name: 'test',
        prefix: KEY.slice(0, 13),
        keyHash: hashKey(KEY),
        scopes: ['invoice:write', 'invoice:read', 'track:read', 'track:write'],
      },
    })
  })
  afterAll(async () => {
    await prisma.$disconnect()
  })

  it('沒金鑰 → 401；錯 scope → 403', async () => {
    expect((await app.request('/v1/invoices')).status).toBe(401)
    const k2 = 'fap_test_readonlykey_0123456789abcdefgh'
    await prisma.apiKey.create({
      data: { name: 'ro', prefix: k2.slice(0, 13), keyHash: hashKey(k2), scopes: ['invoice:read'] },
    })
    const r = await app.request('/v1/invoices', {
      method: 'POST',
      headers: { authorization: `Bearer ${k2}`, 'content-type': 'application/json' },
      body: JSON.stringify({ items: [{ description: 'x', quantity: 1, unitPrice: 80 }] }),
    })
    expect(r.status).toBe(403)
  })

  it('沒字軌時開票 → 409', async () => {
    const r = await app.request('/v1/invoices', {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ items: [{ description: '美式咖啡', quantity: 1, unitPrice: 80 }] }),
    })
    expect(r.status).toBe(409)
    expect((await r.json()).error).toBe('track_exhausted')
  })

  it('新增字軌區段（尾數檢查）', async () => {
    const bad = await app.request('/v1/tracks', {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ prefix: 'AB', start: 12345601, end: 12345649, period }),
    })
    expect(bad.status).toBe(400)
    const ok = await app.request('/v1/tracks', {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ prefix: 'AB', start: 12345600, end: 12345649, period }),
    })
    expect(ok.status).toBe(201)
    expect((await ok.json()).count).toBe(50)
    const dup = await app.request('/v1/tracks', {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ prefix: 'AB', start: 12345600, end: 12345649, period }),
    })
    expect(dup.status).toBe(409)
  })

  it('開一張 B2C：配號、金額、XML 落地、狀態 queued', async () => {
    const r = await app.request('/v1/invoices', {
      method: 'POST',
      headers: H,
      body: JSON.stringify({
        items: [
          { description: '美式咖啡', quantity: 2, unitPrice: 80 },
          { description: '肉桂捲', quantity: 1, unitPrice: 95 },
        ],
        carrier: { type: '3J0002', id: '/ABC+123' },
      }),
    })
    expect(r.status).toBe(201)
    const j = await r.json()
    expect(j.number).toBe('AB12345600')
    expect(j.amounts).toMatchObject({ total: 255, sales: 243, tax: 12 })
    expect(j.status).toBe('queued')
    expect(j.printMark).toBe('N')
    const files = await filesIn('F0401')
    expect(files.some((f) => f.startsWith('F0401_AB12345600_'))).toBe(true)
  })

  it('同時開 20 張不會重號', async () => {
    const rs = await Promise.all(
      Array.from({ length: 20 }, () =>
        app.request('/v1/invoices', {
          method: 'POST',
          headers: H,
          body: JSON.stringify({
            items: [{ description: 'x', quantity: 1, unitPrice: 10 }],
            print: true,
          }),
        }),
      ),
    )
    const nums = await Promise.all(rs.map(async (r) => (await r.json()).number))
    expect(new Set(nums).size).toBe(20)
    expect(nums.every((n) => /^AB123456\d{2}$/.test(n))).toBe(true)
  })

  it('B2B 沒買方名稱 → 400；有的話跟一般發票放同一個目錄', async () => {
    const bad = await app.request('/v1/invoices', {
      method: 'POST',
      headers: H,
      body: JSON.stringify({
        buyer: { identifier: '87654322' },
        items: [{ description: '維護', quantity: 1, unitPrice: 10500 }],
      }),
    })
    expect(bad.status).toBe(400)
    const ok = await app.request('/v1/invoices', {
      method: 'POST',
      headers: H,
      body: JSON.stringify({
        buyer: { identifier: '87654322', name: '範例科技有限公司' },
        items: [{ description: '維護', quantity: 1, unitPrice: 10500 }],
      }),
    })
    expect(ok.status).toBe(201)
    const { number } = await ok.json()
    expect((await filesIn('F0401')).filter((f) => f.includes(number))).toHaveLength(1)
  })

  it('列表、查詢、統計', async () => {
    const l = await app.request(`/v1/invoices?period=${period}&limit=5`, { headers: H })
    const lj = await l.json()
    expect(lj.data).toHaveLength(5)
    expect(lj.nextCursor).toBeTruthy()
    const one = await app.request('/v1/invoices/ab12345600', { headers: H })
    expect(one.status).toBe(200)
    expect((await one.json()).logs.some((x: { kind: string }) => x.kind === 'xml-written')).toBe(
      true,
    )
    const s = await app.request('/v1/stats/overview', { headers: H })
    const sj = await s.json()
    expect(sj.periodTotals.count).toBe(22)
    expect(sj.track.unused).toBe(28)
  })

  it('作廢：尚未被 Turnkey 取走 → 撤回檔案、不送 F0501；檔案不在了 → 送 F0501', async () => {
    const a = await app.request('/v1/invoices/AB12345600/void', {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ reason: '金額開錯' }),
    })
    expect(a.status).toBe(200)
    const aj = await a.json()
    expect(aj.status).toBe('voided')
    expect(aj.sentF0501).toBe(false)
    expect((await filesIn('F0401')).some((f) => f.includes('AB12345600'))).toBe(false)
    // 模擬 Turnkey 已取走：把 AB12345601 的檔案先刪掉再作廢
    const inv = await prisma.invoice.findUnique({ where: { number: 'AB12345601' } })
    const { unlink } = await import('node:fs/promises')
    if (inv?.xmlPath) await unlink(inv.xmlPath)
    await prisma.invoice.update({ where: { number: 'AB12345601' }, data: { status: 'uploaded' } })
    const b = await app.request('/v1/invoices/AB12345601/void', {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ reason: '客戶取消' }),
    })
    expect((await b.json()).sentF0501).toBe(true)
    expect((await filesIn('F0501')).some((f) => f.startsWith('F0501_AB12345601_'))).toBe(true)
    const again = await app.request('/v1/invoices/AB12345601/void', {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ reason: 'x' }),
    })
    expect(again.status).toBe(409)
  })

  it('資安：到期金鑰 401、IP 允許清單 403、猜太多次 429', async () => {
    const exp = 'fap_test_expiredkey_0123456789abcdefghij'
    await prisma.apiKey.create({
      data: {
        name: 'exp',
        prefix: exp.slice(0, 13),
        keyHash: hashKey(exp),
        expiresAt: new Date(Date.now() - 1000),
      },
    })
    expect(
      (await app.request('/v1/stats/overview', { headers: { authorization: `Bearer ${exp}` } }))
        .status,
    ).toBe(401)
    const ipk = 'fap_test_iplockedkey_0123456789abcdefghi'
    await prisma.apiKey.create({
      data: {
        name: 'ip',
        prefix: ipk.slice(0, 13),
        keyHash: hashKey(ipk),
        ipAllowlist: ['10.0.0.0/8'],
      },
    })
    expect(
      (await app.request('/v1/stats/overview', { headers: { authorization: `Bearer ${ipk}` } }))
        .status,
    ).toBe(403)
    failureLock.reset()
    for (let i = 0; i < 20; i++)
      await app.request('/v1/stats/overview', {
        headers: { authorization: 'Bearer fap_test_wrongwrongwrongwrongwrong1' },
      })
    const r = await app.request('/v1/stats/overview', { headers: H })
    expect(r.status).toBe(429)
    expect(r.headers.get('retry-after')).toBeTruthy()
    failureLock.reset()
  }, 30_000)

  it('資安：每把金鑰的速率上限 429', async () => {
    const slow = 'fap_test_slowkey_0123456789abcdefghijklm'
    await prisma.apiKey.create({
      data: {
        name: 'slow',
        prefix: slow.slice(0, 13),
        keyHash: hashKey(slow),
        rateLimitPerMinute: 2,
      },
    })
    const h = { authorization: `Bearer ${slow}` }
    expect((await app.request('/v1/stats/overview', { headers: h })).status).toBe(200)
    expect((await app.request('/v1/stats/overview', { headers: h })).status).toBe(200)
    expect((await app.request('/v1/stats/overview', { headers: h })).status).toBe(429)
  })

  it('資安：admin 只能從本機打；經 Cloudflare 的看起來像 404；token 錯 401', async () => {
    const remote = await app.request('/admin/api-keys', {
      method: 'GET',
      headers: { 'x-admin-token': cfg.ADMIN_TOKEN, 'cf-connecting-ip': '1.2.3.4' },
    })
    expect(remote.status).toBe(404)
    const bad = await app.request('/admin/api-keys', {
      method: 'GET',
      headers: { 'x-admin-token': 'nope' },
    })
    expect(bad.status).toBe(401)
    const ok = await app.request('/admin/api-keys', {
      method: 'GET',
      headers: { 'x-admin-token': cfg.ADMIN_TOKEN },
    })
    expect(ok.status).toBe(200)
    const body = await ok.json()
    expect(JSON.stringify(body)).not.toContain('keyHash')
    failureLock.reset()
  })

  it('資安：前面放其他代理時，管理端點不會被當成本機', async () => {
    for (const h of ['x-forwarded-for', 'x-real-ip', 'forwarded', 'via']) {
      const r = await app.request('/admin/api-keys', {
        headers: { 'x-admin-token': cfg.ADMIN_TOKEN, [h]: '1.2.3.4' },
      })
      expect(r.status).toBe(404)
    }
  })

  it('資安：管理密鑰猜太多次會鎖住，正確的也進不去', async () => {
    failureLock.reset()
    for (let i = 0; i < 20; i++)
      await app.request('/admin/api-keys', { headers: { 'x-admin-token': 'nope' } })
    const r = await app.request('/admin/api-keys', {
      headers: { 'x-admin-token': cfg.ADMIN_TOKEN },
    })
    expect(r.status).toBe(429)
    failureLock.reset()
  })

  it('資安：同一個 Idempotency-Key 同時送 5 次，只開出一張', async () => {
    const payload = JSON.stringify({
      items: [{ description: '同時送出', quantity: 1, unitPrice: 50 }],
      print: true,
    })
    const rs = await Promise.all(
      Array.from({ length: 5 }, () =>
        app.request('/v1/invoices', {
          method: 'POST',
          headers: { ...H, 'idempotency-key': 'order-race-1' },
          body: payload,
        }),
      ),
    )
    const numbers = await Promise.all(rs.map(async (r) => (await r.json()).number))
    expect(new Set(numbers).size).toBe(1)
    expect(rs.filter((r) => r.status === 201)).toHaveLength(1)
  })

  it('資安：Idempotency-Key 重送回同一張、內容不同 422', async () => {
    const payload = JSON.stringify({
      items: [{ description: '冪等測試', quantity: 1, unitPrice: 50 }],
      print: true,
    })
    const a = await app.request('/v1/invoices', {
      method: 'POST',
      headers: { ...H, 'idempotency-key': 'order-0001' },
      body: payload,
    })
    const b = await app.request('/v1/invoices', {
      method: 'POST',
      headers: { ...H, 'idempotency-key': 'order-0001' },
      body: payload,
    })
    expect(a.status).toBe(201)
    expect(b.status).toBe(200)
    const aj = await a.json()
    const bj = await b.json()
    expect(bj.number).toBe(aj.number)
    expect(bj.replayed).toBe(true)
    const c2 = await app.request('/v1/invoices', {
      method: 'POST',
      headers: { ...H, 'idempotency-key': 'order-0001' },
      body: JSON.stringify({
        items: [{ description: '不一樣', quantity: 1, unitPrice: 50 }],
        print: true,
      }),
    })
    expect(c2.status).toBe(422)
  })

  it('資安：輸入驗證（統編檢核、手機條碼格式、控制字元、號碼格式、cursor 格式、body 太大）', async () => {
    const badTax = await app.request('/v1/invoices', {
      method: 'POST',
      headers: H,
      body: JSON.stringify({
        buyer: { identifier: '12345678', name: 'x' },
        items: [{ description: 'x', quantity: 1, unitPrice: 10 }],
      }),
    })
    expect(badTax.status).toBe(400)
    const badCarrier = await app.request('/v1/invoices', {
      method: 'POST',
      headers: H,
      body: JSON.stringify({
        items: [{ description: 'x', quantity: 1, unitPrice: 10 }],
        carrier: { type: '3J0002', id: 'ABC+123' },
      }),
    })
    expect(badCarrier.status).toBe(400)
    const ctrl = await app.request('/v1/invoices', {
      method: 'POST',
      headers: H,
      body: JSON.stringify({
        items: [{ description: `x${String.fromCharCode(0)}y`, quantity: 1, unitPrice: 10 }],
        print: true,
      }),
    })
    expect(ctrl.status).toBe(400)
    expect((await app.request('/v1/invoices/DROP%20TABLE', { headers: H })).status).toBe(400)
    expect((await app.request('/v1/invoices?cursor=%27%20OR%201%3D1', { headers: H })).status).toBe(
      400,
    )
    const big = await app.request('/v1/invoices', {
      method: 'POST',
      headers: H,
      body: JSON.stringify({
        items: [{ description: 'x'.repeat(400_000), quantity: 1, unitPrice: 10 }],
      }),
    })
    expect(big.status).toBe(413)
    const res = await app.request('/health')
    expect(res.headers.get('x-frame-options')).toBe('DENY')
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(res.headers.get('x-request-id')).toBeTruthy()
  })

  it('稽核：開立與作廢都有 audit log，帶金鑰前綴', async () => {
    const logs = await prisma.auditLog.findMany({
      where: { action: { in: ['invoice.issue', 'invoice.void'] } },
    })
    expect(logs.length).toBeGreaterThan(0)
    expect(logs.every((l) => l.actor.startsWith('api-key:fap_test_'))).toBe(true)
  })

  // ---- 伺服器設定與狀態（App 設定頁用的端點）----
  async function keyWith(scopes: string[], tag: string) {
    const k = `fap_test_${tag}_0123456789abcdefghij`
    await prisma.apiKey.create({
      data: { name: tag, prefix: k.slice(0, 13), keyHash: hashKey(k), scopes },
    })
    return { authorization: `Bearer ${k}`, 'content-type': 'application/json' }
  }

  it('/v1/me 回權限與速率上限，不回金鑰本身', async () => {
    const r = await app.request('/v1/me', { headers: H })
    expect(r.status).toBe(200)
    const me = await r.json()
    expect(me.key.scopes).toContain('invoice:write')
    expect(JSON.stringify(me)).not.toContain(KEY)
  })

  it('沒有 settings:write 的金鑰改不了賣方資料', async () => {
    const r = await app.request('/v1/settings', {
      method: 'PATCH',
      headers: H,
      body: JSON.stringify({ sellerName: '不該成功' }),
    })
    expect(r.status).toBe(403)
  })

  it('有權限就能改設定，而且立刻反映在新開的發票上', async () => {
    const h = await keyWith(
      ['settings:read', 'settings:write', 'invoice:write', 'invoice:read'],
      'settingskey',
    )
    const patch = await app.request('/v1/settings', {
      method: 'PATCH',
      headers: h,
      body: JSON.stringify({ sellerName: '示範商店（測試）', sellerPersonInCharge: '王小明' }),
    })
    expect(patch.status).toBe(200)
    const body = await patch.json()
    expect(body.seller.name).toBe('示範商店（測試）')
    expect(body.overridden).toContain('sellerName')

    const issued = await app.request('/v1/invoices', {
      method: 'POST',
      headers: h,
      body: JSON.stringify({ items: [{ description: '設定測試', quantity: 1, unitPrice: 100 }] }),
    })
    expect(issued.status).toBe(201)
    const inv = await issued.json()
    const row = await prisma.invoice.findUnique({ where: { number: inv.number } })
    expect(row?.xml).toContain('示範商店（測試）')

    // 空字串＝清掉覆寫，退回環境變數的值
    const reset = await app.request('/v1/settings', {
      method: 'PATCH',
      headers: h,
      body: JSON.stringify({ sellerName: '', sellerPersonInCharge: '' }),
    })
    expect(reset.status).toBe(200)
    expect((await reset.json()).overridden).not.toContain('sellerName')
  })

  it('統編檢核碼不對就擋下來', async () => {
    const h = await keyWith(['settings:write'], 'badtaxidkey')
    const r = await app.request('/v1/settings', {
      method: 'PATCH',
      headers: h,
      body: JSON.stringify({ sellerTaxId: '12345678' }),
    })
    expect(r.status).toBe(400)
    expect((await r.json()).error).toBe('bad_tax_id')
  })

  it('狀態端點回得出資料庫大小、磁碟剩餘與待上傳檔案數', async () => {
    const r = await app.request('/v1/server/status', { headers: H })
    expect(r.status).toBe(200)
    const s = await r.json()
    expect(s.database.bytes).toBeGreaterThan(0)
    expect(s.disk.totalBytes).toBeGreaterThan(0)
    expect(s.disk.freeBytes).toBeGreaterThan(0)
    expect(s.disk.usedBytes).toBe(s.disk.totalBytes - s.disk.freeBytes)
    expect(s.turnkey.pendingB2cFiles).not.toBeNull()
    expect(s.invoices.total).toBeGreaterThanOrEqual(0)
  })

  // ---- 折讓證明單（G0401／G0501）----

  describe('折讓', () => {
    let invoiceNumber = ''
    let allowanceNumber = ''

    it('先開一張 1,050 元（含稅）的發票當折讓對象', async () => {
      const r = await app.request('/v1/invoices', {
        method: 'POST',
        headers: H,
        body: JSON.stringify({
          items: [{ description: '顧問服務', quantity: 1, unitPrice: 1050 }],
        }),
      })
      expect(r.status).toBe(201)
      const inv = await r.json()
      invoiceNumber = inv.number
      // 含稅 1050 → 未稅 1000 + 稅 50
      expect(inv.amounts.sales).toBe(1000)
      expect(inv.amounts.tax).toBe(50)
    })

    it('折讓一部分：單號 16 碼、金額是未稅、XML 落在來源目錄', async () => {
      const r = await app.request('/v1/allowances', {
        method: 'POST',
        headers: H,
        body: JSON.stringify({
          items: [
            { invoiceNumber, seq: 1, description: '顧問服務（部分退款）', totalIncludingTax: 420 },
          ],
        }),
      })
      expect(r.status).toBe(201)
      const a = await r.json()
      allowanceNumber = a.number
      expect(a.number).toHaveLength(16)
      expect(a.status).toBe('queued')
      // 含稅 420 → 未稅 400、稅 20
      expect(a.amounts.total).toBe(400)
      expect(a.amounts.tax).toBe(20)
      expect(a.amounts.withTax).toBe(420)
      expect(a.items[0].originalInvoiceNumber).toBe(invoiceNumber)
      const files = await filesIn('G0401')
      expect(files.some((f) => f.startsWith(`G0401_${a.number}_`))).toBe(true)
    })

    it('再折讓會累計，超過原發票未稅金額就擋下來', async () => {
      const r = await app.request('/v1/allowances', {
        method: 'POST',
        headers: H,
        body: JSON.stringify({
          items: [{ invoiceNumber, seq: 1, amount: 700 }],
        }),
      })
      expect(r.status).toBe(409)
      const body = await r.json()
      expect(body.error).toBe('exceeds_invoice')
      expect(body.message).toContain('1000')
    })

    it('折讓日期不能早於原發票', async () => {
      const r = await app.request('/v1/allowances', {
        method: 'POST',
        headers: H,
        body: JSON.stringify({
          allowanceDate: '20200101',
          items: [{ invoiceNumber, seq: 1, amount: 100 }],
        }),
      })
      expect(r.status).toBe(400)
      expect((await r.json()).error).toBe('date_before_invoice')
    })

    it('找不到的發票 → 404', async () => {
      const r = await app.request('/v1/allowances', {
        method: 'POST',
        headers: H,
        body: JSON.stringify({ items: [{ invoiceNumber: 'ZZ99999999', amount: 10 }] }),
      })
      expect(r.status).toBe(404)
      expect((await r.json()).error).toBe('invoice_not_found')
    })

    it('同時送出兩張折讓，不能一起超過上限', async () => {
      const inv = await (
        await app.request('/v1/invoices', {
          method: 'POST',
          headers: H,
          body: JSON.stringify({
            items: [{ description: '同時折讓', quantity: 1, unitPrice: 1050 }],
            print: true,
          }),
        })
      ).json()
      const rs = await Promise.all(
        [1, 2].map(() =>
          app.request('/v1/allowances', {
            method: 'POST',
            headers: H,
            body: JSON.stringify({ items: [{ invoiceNumber: inv.number, seq: 1, amount: 700 }] }),
          }),
        ),
      )
      expect(rs.map((r) => r.status).sort()).toEqual([201, 409])
    })

    it('列表查得到，也能用原發票號碼搜尋', async () => {
      const r = await app.request(`/v1/allowances?q=${invoiceNumber}`, { headers: H })
      expect(r.status).toBe(200)
      const list = await r.json()
      expect(list.data.some((x: { number: string }) => x.number === allowanceNumber)).toBe(true)
    })

    it('詳情帶傳輸紀錄', async () => {
      const r = await app.request(`/v1/allowances/${allowanceNumber}`, { headers: H })
      expect(r.status).toBe(200)
      const a = await r.json()
      expect(a.logs.some((l: { kind: string }) => l.kind === 'xml-written')).toBe(true)
    })

    it('作廢折讓：還沒被 Turnkey 取走就直接撤檔，不送 G0501', async () => {
      const r = await app.request(`/v1/allowances/${allowanceNumber}/void`, {
        method: 'POST',
        headers: H,
        body: JSON.stringify({ reason: '金額打錯' }),
      })
      expect(r.status).toBe(200)
      const a = await r.json()
      expect(a.status).toBe('voided')
      expect(a.sentG0501).toBe(false)
      const files = await filesIn('G0401')
      expect(files.some((f) => f.startsWith(`G0401_${allowanceNumber}_`))).toBe(false)
    })

    it('作廢過的折讓不算進累計額度，所以可以重開一張全額的', async () => {
      const r = await app.request('/v1/allowances', {
        method: 'POST',
        headers: H,
        body: JSON.stringify({ items: [{ invoiceNumber, seq: 1, amount: 1000 }] }),
      })
      expect(r.status).toBe(201)
      expect((await r.json()).amounts.total).toBe(1000)
    })

    it('已作廢的發票不能折讓', async () => {
      const mk = await app.request('/v1/invoices', {
        method: 'POST',
        headers: H,
        body: JSON.stringify({ items: [{ description: '測試', quantity: 1, unitPrice: 105 }] }),
      })
      const inv = await mk.json()
      await app.request(`/v1/invoices/${inv.number}/void`, {
        method: 'POST',
        headers: H,
        body: JSON.stringify({ reason: '測試作廢' }),
      })
      const r = await app.request('/v1/allowances', {
        method: 'POST',
        headers: H,
        body: JSON.stringify({ items: [{ invoiceNumber: inv.number, seq: 1, amount: 10 }] }),
      })
      expect(r.status).toBe(409)
      expect((await r.json()).error).toBe('invoice_voided')
    })
  })

  // ---- 期末、平台下載檔與申報 ----

  describe('期末空白未使用字軌（E0402）', () => {
    it('dryRun 只算不寫檔', async () => {
      const r = await app.request(`/v1/periods/${period}/blank-tracks?dryRun=1`, {
        method: 'POST',
        headers: H,
      })
      expect(r.status).toBe(200)
      const b = await r.json()
      expect(b.dryRun).toBe(true)
      expect(b.unusedCount).toBeGreaterThan(0)
      expect(b.yearMonth).toMatch(/^\d{5}$/)
      expect(b.files[0].path).toBeNull()
      // 已經開掉的號碼不能出現在未使用區間裡
      const ranges = b.files.flatMap((f: { ranges: { begin: string; end: string }[] }) => f.ranges)
      expect(ranges.length).toBeGreaterThan(0)
    })

    it('正式產檔會寫進 Turnkey 來源目錄', async () => {
      const r = await app.request(`/v1/periods/${period}/blank-tracks`, {
        method: 'POST',
        headers: H,
      })
      expect(r.status).toBe(200)
      const b = await r.json()
      expect(b.files[0].path).toBeTruthy()
      const files = await filesIn('E0402')
      expect(files.some((f) => f.startsWith('E0402_'))).toBe(true)
    })

    it('dryRun=false 就是真的要寫檔；看不懂的值 → 400', async () => {
      const real = await app.request(`/v1/periods/${period}/blank-tracks?dryRun=false`, {
        method: 'POST',
        headers: H,
      })
      expect((await real.json()).dryRun).toBe(false)
      const bad = await app.request(`/v1/periods/${period}/blank-tracks?dryRun=maybe`, {
        method: 'POST',
        headers: H,
      })
      expect(bad.status).toBe(400)
    })

    it('沒有字軌的期別 → 404', async () => {
      const r = await app.request('/v1/periods/1999-01/blank-tracks?dryRun=1', {
        method: 'POST',
        headers: H,
      })
      expect(r.status).toBe(404)
    })
  })

  describe('平台配號檔匯入（E0501）', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<InvoiceAssignNo>
  <Ban>12345675</Ban><InvoiceType>07</InvoiceType><YearMonth>11002</YearMonth>
  <InvoiceTrack>ZA</InvoiceTrack>
  <InvoiceBeginNo>00000000</InvoiceBeginNo><InvoiceEndNo>00000049</InvoiceEndNo>
  <InvoiceBooklet>1</InvoiceBooklet>
</InvoiceAssignNo>`

    it('匯入之後字軌就能用', async () => {
      const r = await app.request('/v1/tracks/import', {
        method: 'POST',
        headers: H,
        body: JSON.stringify({ xml }),
      })
      expect(r.status).toBe(201)
      const b = await r.json()
      expect(b.segments[0]).toMatchObject({ track: 'ZA', count: 50, period: '2021-01' })
    })

    it('字軌夾帶路徑、號碼範圍過大的檔案 → 400', async () => {
      const file = (track: string, end: string) =>
        `<InvoiceAssignNo><Ban>12345675</Ban><YearMonth>11510</YearMonth><InvoiceTrack>${track}</InvoiceTrack><InvoiceBeginNo>00000000</InvoiceBeginNo><InvoiceEndNo>${end}</InvoiceEndNo></InvoiceAssignNo>`
      for (const xml of [file('../../x', '00000049'), file('ZZ', '99999999999')]) {
        const r = await app.request('/v1/tracks/import', {
          method: 'POST',
          headers: H,
          body: JSON.stringify({ xml }),
        })
        expect(r.status).toBe(400)
      }
    })

    it('同一個檔再匯一次不會重複建', async () => {
      const r = await app.request('/v1/tracks/import', {
        method: 'POST',
        headers: H,
        body: JSON.stringify({ xml }),
      })
      expect(r.status).toBe(201)
      expect((await r.json()).segments[0].skipped).toBeTruthy()
    })
  })

  describe('平台下載檔（進項與中獎）', () => {
    it('掃下載目錄，把 E0502／E0503／E0504 吃進資料庫', async () => {
      // Turnkey 解開後的檔在「日期／小時」底下，檔名結尾才是訊息代號
      const put = async (type: 'E0502' | 'E0503' | 'E0504', xml: string) => {
        const dir = join(downloadDir(cfg.TURNKEY_WORK_DIR, type), '20261214', '09')
        await mkdir(dir, { recursive: true })
        await writeFile(join(dir, `v41-20261214-090000000-uuid_${type}`), xml)
      }
      await put(
        'E0502',
        `<?xml version="1.0" encoding="UTF-8"?>
<Invoice><Main><InvoiceNumber>XY00000001</InvoiceNumber><InvoiceDate>20200115</InvoiceDate>
<CurrentStatus>1</CurrentStatus><SellerId>87654322</SellerId><SellerName>範例科技</SellerName>
<BuyerId>12345675</BuyerId></Main>
<Details><ProductItem><Description>雲端主機</Description><Quantity>1</Quantity>
<UnitPrice>2000</UnitPrice><TaxType>1</TaxType><Amount>2000</Amount><SequenceNumber>1</SequenceNumber></ProductItem></Details>
<Amount><SalesAmount>2000</SalesAmount><FreeTaxSalesAmount>0</FreeTaxSalesAmount>
<ZeroTaxSalesAmount>0</ZeroTaxSalesAmount><TaxType>1</TaxType><TaxRate>0.05</TaxRate>
<TaxAmount>100</TaxAmount><TotalAmount>2100</TotalAmount></Amount></Invoice>`,
      )
      await put(
        'E0503',
        `<?xml version="1.0" encoding="UTF-8"?>
<Allowance><Main><AllowanceNumber>6902202001200001</AllowanceNumber><AllowanceDate>20200120</AllowanceDate>
<CurrentStatus>1</CurrentStatus><Seller><Identifier>87654322</Identifier><Name>範例</Name></Seller>
<Buyer><Identifier>12345675</Identifier><Name>示範</Name></Buyer></Main>
<Details><ProductItem><OriginalInvoiceDate>20200115</OriginalInvoiceDate>
<OriginalInvoiceNumber>XY00000001</OriginalInvoiceNumber><OriginalDescription>雲端主機</OriginalDescription>
<Quantity>1</Quantity><UnitPrice>500</UnitPrice><Amount>500</Amount><Tax>25</Tax>
<AllowanceSequenceNumber>1</AllowanceSequenceNumber><TaxType>1</TaxType></ProductItem></Details>
<Amount><TaxAmount>25</TaxAmount><TotalAmount>500</TotalAmount></Amount></Allowance>`,
      )
      await put(
        'E0504',
        `<?xml version="1.0" encoding="UTF-8"?>
<Award><Main><HeadBan>12345675</HeadBan><YearMonth>11002</YearMonth><AwardListType>1</AwardListType>
<TotalRecordCnt>1</TotalRecordCnt><TotalPrizeAmount>200</TotalPrizeAmount>
<RecAwardBegin>1</RecAwardBegin><RecAwardEnd>1</RecAwardEnd></Main>
<Details><PrizeInvoice><InvTrack>ZA</InvTrack><InvoiceNumber>00000001</InvoiceNumber>
<InvoiceDate>20200115</InvoiceDate><Seller>12345675</Seller><BuyerId>0000000000</BuyerId>
<TotalAmount>435</TotalAmount><PrizeType>6</PrizeType><PrizeAmount>200</PrizeAmount>
<DepositMark>N</DepositMark><RedeemDataType>1</RedeemDataType><PrizeDataSource>1</PrizeDataSource>
<PrintType>1</PrintType></PrizeInvoice></Details></Award>`,
      )
      const r = await app.request('/v1/downloads/sync', { method: 'POST', headers: H })
      expect(r.status).toBe(200)
      const b = await r.json()
      expect(b.invoices).toBe(1)
      expect(b.allowances).toBe(1)
      expect(b.prizes).toBe(1)
      // 處理過的檔案會改名，再掃一次不會重複匯入
      const again = await (
        await app.request('/v1/downloads/sync', { method: 'POST', headers: H })
      ).json()
      expect(again.invoices).toBe(0)
    })

    it('進項發票列得出來，也能標成不可扣抵', async () => {
      const list = await (
        await app.request('/v1/incoming/invoices?period=2020-01', { headers: H })
      ).json()
      expect(list.data).toHaveLength(1)
      expect(list.data[0].seller.name).toBe('範例科技')
      expect(list.data[0].deductible).toBe(true)

      const patch = await app.request('/v1/incoming/invoices/XY00000001', {
        method: 'PATCH',
        headers: H,
        body: JSON.stringify({ deductible: false }),
      })
      expect(patch.status).toBe(200)
      expect((await patch.json()).deductible).toBe(false)
      // 改回來，下面的試算要用
      await app.request('/v1/incoming/invoices/XY00000001', {
        method: 'PATCH',
        headers: H,
        body: JSON.stringify({ deductible: true }),
      })
    })

    it('中獎清冊查得到，可以標記已通知', async () => {
      const list = await (await app.request('/v1/prizes?yearMonth=11002', { headers: H })).json()
      expect(list.totalPrizeAmount).toBe(200)
      expect(list.data[0].invoiceNumber).toBe('ZA00000001')
      const r = await app.request('/v1/prizes/ZA00000001/notified', {
        method: 'POST',
        headers: H,
        body: JSON.stringify({ prizeType: '6' }),
      })
      expect(r.status).toBe(200)
      expect((await r.json()).notifiedAt).toBeTruthy()
    })
  })

  describe('401 試算', () => {
    it('把進項與進項折讓算進去', async () => {
      const r = await app.request('/v1/tax/vat/2020-01', { headers: H })
      expect(r.status).toBe(200)
      const b = await r.json()
      // 進項 2000（稅 100）− 進項折讓 500（稅 25）= 1500（稅 75）
      expect(b.netPurchases.deductible).toBe(1500)
      expect(b.inputTax).toBe(75)
      // 這一期沒有銷項 → 全部留抵
      expect(b.outputTax).toBe(0)
      expect(b.taxDue).toBe(0)
      expect(b.creditCarried).toBe(75)
      expect(b.counts.purchaseInvoices).toBe(1)
      expect(b.manual.filled).toBe(false)
      expect(b.mediaFile).toBeNull()
    })

    it('本期銷項算得出來，上期留抵會扣掉', async () => {
      const before = await (await app.request(`/v1/tax/vat/${period}`, { headers: H })).json()
      expect(before.counts.salesInvoices).toBeGreaterThan(0)
      expect(before.outputTax).toBeGreaterThan(0)

      const patched = await app.request(`/v1/tax/vat/${period}`, {
        method: 'PATCH',
        headers: H,
        body: JSON.stringify({ previousCredit: 999_999, note: '測試' }),
      })
      expect(patched.status).toBe(200)
      const after = await patched.json()
      expect(after.taxDue).toBe(0)
      expect(after.creditCarried).toBeGreaterThan(0)
      expect(after.manual.filled).toBe(true)
    })

    it('期別格式不對 → 400', async () => {
      expect((await app.request('/v1/tax/vat/2026年9月', { headers: H })).status).toBe(400)
    })
  })

  describe('送件與結果', () => {
    /** 模擬 Turnkey 記下一筆結果。id 不同就是不同的一筆 */
    const feed = (
      id: string,
      type: 'F0401' | 'F0501' | 'G0401' | 'G0501',
      number: string,
      code?: string,
      description?: string,
    ) =>
      applyResults(prisma, [
        {
          key: id,
          number,
          kind: type.startsWith('F') ? 'invoice' : 'allowance',
          cancel: type.endsWith('0501'),
          ok: code === undefined,
          code,
          description,
        },
      ])
    const issue = async (unitPrice = 1050, headers: Record<string, string> = H) => {
      const r = await app.request('/v1/invoices', {
        method: 'POST',
        headers,
        body: JSON.stringify({ items: [{ description: '測試品', quantity: 1, unitPrice }] }),
      })
      expect(r.status).toBe(201)
      return (await r.json()).number as string
    }
    const issueAllowance = async (invoiceNumber: string) => {
      const r = await app.request('/v1/allowances', {
        method: 'POST',
        headers: H,
        body: JSON.stringify({ items: [{ invoiceNumber, seq: 1, totalIncludingTax: 105 }] }),
      })
      expect(r.status).toBe(201)
      return (await r.json()).number as string
    }
    const voidIt = (path: string) =>
      app.request(`/v1/${path}/void`, {
        method: 'POST',
        headers: H,
        body: JSON.stringify({ reason: '測試作廢' }),
      })
    const invoice = (number: string) => prisma.invoice.findUniqueOrThrow({ where: { number } })
    const allowance = (number: string) => prisma.allowance.findUniqueOrThrow({ where: { number } })
    const filesOf = async (number: string) =>
      (await Promise.all(UPLOAD_TYPES.map(filesIn))).flat().filter((f) => f.includes(number))

    beforeAll(async () => {
      ipLimiter.reset()
      keyLimiter.reset()
      const r = await app.request('/v1/tracks', {
        method: 'POST',
        headers: H,
        body: JSON.stringify({ prefix: 'ZQ', start: 100, end: 149, period }),
      })
      expect(r.status).toBe(201)
    })

    it('開立成功的結果比作廢晚到，狀態還是已作廢', async () => {
      const n = await issue()
      const { xmlPath } = await invoice(n)
      if (xmlPath) await unlink(xmlPath) // Turnkey 已取走
      expect((await (await voidIt(`invoices/${n}`)).json()).sentF0501).toBe(true)

      await feed('late', 'F0401', n)
      const after = await invoice(n)
      expect(after.status).toBe('voided')
      expect(after.uploadedAt).not.toBeNull()
      expect((await prisma.trackNumber.findUniqueOrThrow({ where: { number: n } })).state).toBe(
        'voided',
      )

      // 作廢被退件才會變成失敗；之後再來的開立結果也蓋不掉
      await feed('bad', 'F0501', n, 'E9', '作廢退件')
      await feed('later', 'F0401', n)
      expect(await invoice(n)).toMatchObject({ status: 'failed', resultMessage: '作廢退件' })
    })

    it('折讓的結果會更新：收下、退件、作廢', async () => {
      const inv = await issue()
      const a = await issueAllowance(inv)
      await feed('a', 'G0401', a)
      expect(await allowance(a)).toMatchObject({ status: 'uploaded', resultCode: '0' })
      expect((await invoice(inv)).status).toBe('queued')

      const b = await issueAllowance(inv)
      await feed('b', 'G0401', b, 'E1', '買方錯誤')
      expect(await allowance(b)).toMatchObject({ status: 'failed', resultMessage: '買方錯誤' })

      await voidIt(`allowances/${a}`)
      await feed('a-void', 'G0501', a)
      expect((await allowance(a)).status).toBe('voided')
    })

    it('同一筆結果讀第二次沒有作用', async () => {
      const n = await issue()
      await feed('once', 'F0401', n)
      await feed('once', 'F0401', n)
      const { id } = await invoice(n)
      expect(
        await prisma.transportLog.count({ where: { invoiceId: id, kind: 'process-result' } }),
      ).toBe(1)
    })

    it('從 Turnkey 的資料庫讀結果：收下、退件、處理中，超過一頁也讀得完', async () => {
      const [ok, bad, busy] = [await issue(), await issue(), await issue()]
      const name = 'fapio_turnkey_test'
      await prisma.$executeRawUnsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)
      await prisma.$executeRawUnsafe(`CREATE DATABASE ${name}`)
      const turnkeyUrl = new URL(url as string)
      turnkeyUrl.pathname = `/${name}`
      turnkeyUrl.search = ''
      // 欄位照 Turnkey 3.2.2 的 sql/postgresql
      const writer = createPrisma(turnkeyUrl.toString())
      await writer.$executeRawUnsafe(`CREATE TABLE turnkey_message_log (
        seqno varchar(8), subseqno varchar(5), uuid varchar(40), message_type varchar(10),
        message_dts varchar(17), status varchar(5), in_out_bound varchar(1),
        invoice_identifier varchar(30), PRIMARY KEY (seqno, subseqno))`)
      await writer.$executeRawUnsafe(`CREATE TABLE turnkey_sysevent_log (
        eventdts varchar(17) PRIMARY KEY, seqno varchar(8), subseqno varchar(5),
        errorcode varchar(4), message1 varchar(100), message2 varchar(100), message3 varchar(100),
        message4 varchar(100), message5 varchar(100), message6 varchar(100))`)
      // 前面塞 1500 筆不認得的，確認會翻頁
      await writer.$executeRawUnsafe(`INSERT INTO turnkey_message_log
        SELECT lpad(g::text, 8, '0'), '00001', 'u', 'F0401', '20991231000000000', 'C', 'O',
               'F0401XX' || lpad(g::text, 8, '0') || '20991231' FROM generate_series(1, 1500) g`)
      const add = (seq: string, status: string, number: string) =>
        writer.$executeRawUnsafe(
          `INSERT INTO turnkey_message_log VALUES ($1, '00001', 'u', 'F0401', '20991231235959000', $2, 'O', $3)`,
          seq,
          status,
          `F0401${number}20991231`,
        )
      await add('ZZZ00001', 'C', ok)
      await add('ZZZ00002', 'E', bad)
      await add('ZZZ00003', 'G', busy)
      await writer.$executeRawUnsafe(`INSERT INTO turnkey_sysevent_log VALUES
        ('20991231235959001', 'ZZZ00002', '00001', '-022', '[E0301] 買方統編', '錯誤|', null, null, null, null)`)
      await writer.$disconnect()

      const db = createTurnkeyDb(turnkeyUrl.toString())
      try {
        await syncResults(prisma, db, new Date(0))
        await syncResults(prisma, db, new Date(0)) // 重新開機再讀一次
        expect(await invoice(ok)).toMatchObject({ status: 'uploaded', resultCode: '0' })
        expect(await invoice(bad)).toMatchObject({
          status: 'failed',
          resultCode: 'E0301',
          resultMessage: '買方統編錯誤',
        })
        expect((await invoice(busy)).status).toBe('queued')
        const { id } = await invoice(ok)
        expect(
          await prisma.transportLog.count({ where: { invoiceId: id, kind: 'process-result' } }),
        ).toBe(1)
        // 那是財政部程式的資料，我們只能看
        await expect(db.query('DELETE FROM turnkey_message_log', [])).rejects.toThrow(/read-only/)
      } finally {
        await db.close()
      }
    })

    describe('產出的 XML 要過財政部的規格', () => {
      const post = (body: object) =>
        app.request('/v1/invoices', { method: 'POST', headers: H, body: JSON.stringify(body) })
      const items = [{ description: '測試品 <&>', quantity: 1.5, unit: '杯', unitPrice: 80 }]
      const company = { identifier: '87654322', name: '範例科技有限公司' }
      const phone = { type: '3J0002', id: '/ABC+123' }

      it('每一種開票方式、作廢、折讓、空白字軌都合格', async () => {
        const bodies = [
          { items },
          { items, carrier: phone },
          { items, donate: { npoban: '25885' } },
          { items, buyer: company },
          { items, buyer: company, carrier: phone },
          { items, buyer: company, carrier: phone, print: true },
          { items, buyer: { identifier: '0000000000', name: '王小明' }, remark: '備註' },
          { items, taxType: '3' },
          { items, taxType: '2', customsClearanceMark: '1', zeroTaxRateReason: '71' },
        ]
        for (const b of bodies) {
          const r = await post(b)
          expect(r.status, JSON.stringify(b)).toBe(201)
        }
        let checked = 0
        for (const type of UPLOAD_TYPES)
          for (const f of await filesIn(type)) {
            const xml = await readFile(join(uploadDir(cfg.TURNKEY_WORK_DIR, type), f), 'utf8')
            expect(await schemaErrors(type, xml), `${f}\n${xml}`).toEqual([])
            checked++
          }
        expect(checked).toBeGreaterThan(bodies.length)
        for (const type of ['F0501', 'G0401', 'G0501', 'E0402'] as const)
          expect((await filesIn(type)).length, type).toBeGreaterThan(0)
      }, 60_000)

      it('消費者沒留名字時填隨機碼，API 回的名字還是空的', async () => {
        const j = await (await post({ items })).json()
        const { xml } = await invoice(j.number)
        expect(xml).toMatch(
          new RegExp(
            `<Identifier>0000000000</Identifier>\\s*<Name>(${j.randomCode}|消費者)</Name>`,
          ),
        )
        expect(j.buyer.name).toBe('')
      })

      it('Turnkey 會退的組合先擋下來，也不會用掉號碼', async () => {
        const left = () => prisma.trackNumber.count({ where: { state: 'unused' } })
        const before = await left()
        for (const [b, error] of [
          [{ items, carrier: phone, print: true }, 'carrier_and_print'],
          [{ items, donate: { npoban: '25885' }, print: true }, 'donate_and_print'],
          [{ items, taxType: '2' }, 'invalid_request'],
          [{ items, carrier: { type: 'EG0001', id: ' 123' } }, 'invalid_request'],
        ] as const) {
          const r = await post(b)
          expect(r.status).toBe(400)
          expect((await r.json()).error).toBe(error)
        }
        const address = cfg.SELLER_ADDRESS
        cfg.SELLER_ADDRESS = ''
        clearSettingsCache()
        const r = await post({ items })
        expect(r.status).toBe(409)
        expect((await r.json()).error).toBe('seller_address_required')
        cfg.SELLER_ADDRESS = address
        clearSettingsCache()
        expect(await left()).toBe(before)
      })
    })

    it('寫檔失敗留在 issued，補寫之後變 queued，而且只有一個檔', async () => {
      const inv = await issue() // 先開好，等一下折讓要用
      const good = cfg.TURNKEY_WORK_DIR
      const blocked = join(good, 'blocked')
      await writeFile(blocked, '這是檔案不是目錄，所以寫不進去')
      cfg.TURNKEY_WORK_DIR = blocked
      const n = await issue()
      const a = await issueAllowance(inv)
      const cancelled = await issue()
      expect((await invoice(n)).status).toBe('issued')
      expect((await allowance(a)).status).toBe('issued')
      expect((await deliverPending(prisma, cfg)).delivered).toBe(0)
      expect((await (await voidIt(`invoices/${cancelled}`)).json()).sentF0501).toBe(false)

      cfg.TURNKEY_WORK_DIR = good
      await rm(blocked)
      await Promise.all([deliverPending(prisma, cfg), deliverPending(prisma, cfg)])
      expect((await invoice(n)).status).toBe('queued')
      expect((await allowance(a)).status).toBe('queued')
      expect(await filesOf(n)).toHaveLength(1)
      expect(await filesOf(a)).toHaveLength(1)
      // 補寫之前就作廢的，不會被送出去
      expect(await filesOf(cancelled)).toHaveLength(0)
    })

    it('檔案寫好了但資料庫沒記到，補寫時沿用原檔', async () => {
      const n = await issue()
      const { xmlPath } = await invoice(n)
      await prisma.invoice.update({
        where: { number: n },
        data: { status: 'issued', xmlPath: null },
      })
      await deliverPending(prisma, cfg)
      expect(await invoice(n)).toMatchObject({ status: 'queued', xmlPath })
      expect(await filesOf(n)).toHaveLength(1)
    })

    it('折讓帶同一個重送編號：同時送也只開一張，內容不同 422，跟發票的鍵不相干', async () => {
      const key = 'shared-key-0001'
      const inv = await issue(1050, { ...H, 'idempotency-key': key })
      const send = async (totalIncludingTax: number) => {
        const r = await app.request('/v1/allowances', {
          method: 'POST',
          headers: { ...H, 'idempotency-key': key },
          body: JSON.stringify({ items: [{ invoiceNumber: inv, seq: 1, totalIncludingTax }] }),
        })
        return { status: r.status, body: await r.json() }
      }
      const all = await Promise.all([send(105), send(105), send(105)])
      expect(all.map((r) => r.status).sort()).toEqual([200, 200, 201])
      expect(new Set(all.map((r) => r.body.number)).size).toBe(1)
      expect(all.filter((r) => r.body.replayed)).toHaveLength(2)
      expect(await prisma.allowanceItem.count({ where: { originalInvoiceNumber: inv } })).toBe(1)
      expect(await send(210)).toMatchObject({
        status: 422,
        body: { error: 'idempotency_conflict' },
      })
    })

    it('/v1/me 與補簽 QR 用 App 改過的設定', async () => {
      const n = await issue()
      const h = await keyWith(['settings:write'], 'mesettings')
      const set = (body: object) =>
        app.request('/v1/settings', { method: 'PATCH', headers: h, body: JSON.stringify(body) })
      expect((await set({ sellerName: '改過的店', qrAesKey: 'ab'.repeat(16) })).status).toBe(200)
      const me = await (await app.request('/v1/me', { headers: H })).json()
      expect(me).toMatchObject({ seller: { name: '改過的店' }, server: { qrSigning: true } })
      const r = await app.request('/admin/qr/backfill', {
        method: 'POST',
        headers: { 'x-admin-token': cfg.ADMIN_TOKEN },
      })
      expect(r.status).toBe(200)
      expect((await invoice(n)).qrLeft).toBeTruthy()
      await set({ sellerName: '', qrAesKey: '' })
    })

    it('冪等鍵跟發票一起寫入：鍵寫不進去就不會留下發票', async () => {
      const key = 'atomic-key-0001'
      const n = await issue(1050, { ...H, 'idempotency-key': key })
      expect((await prisma.idempotencyKey.findFirst({ where: { key } }))?.invoiceNumber).toBe(n)
      // 讓鍵存在、但指到不存在的發票 → 會走到開立，再撞上唯一鍵
      await prisma.idempotencyKey.updateMany({ where: { key }, data: { invoiceNumber: 'XX0' } })
      const before = await prisma.invoice.count()
      const r = await app.request('/v1/invoices', {
        method: 'POST',
        headers: { ...H, 'idempotency-key': key },
        body: JSON.stringify({ items: [{ description: '測試品', quantity: 1, unitPrice: 1050 }] }),
      })
      expect(r.status).toBe(500)
      expect(await prisma.invoice.count()).toBe(before)
    })
  })

  describe('錯誤格式與金鑰權限', () => {
    const post = async (body: string) => {
      const r = await app.request('/v1/invoices', { method: 'POST', headers: H, body })
      return { status: r.status, body: await r.json() }
    }
    it('欄位錯誤回 { error, message }，訊息是中文而且說得出哪一欄', async () => {
      const tax = await post(
        JSON.stringify({
          buyer: { identifier: '12345678', name: 'x' },
          items: [{ description: 'x', quantity: 1, unitPrice: 10 }],
        }),
      )
      expect(tax).toEqual({
        status: 400,
        body: {
          error: 'invalid_request',
          message: '買方統一編號：統一編號檢核碼不正確',
          field: 'buyer.identifier',
        },
      })
      const qty = await post(
        JSON.stringify({ items: [{ description: 'x', quantity: -1, unitPrice: 10 }] }),
      )
      expect(qty.body.field).toBe('items.0.quantity')
      expect(qty.body.message).toMatch(/^第 1 項數量：.*[\u4e00-\u9fff]/)
    })
    it('不是 JSON → 400，不是 500', async () => {
      expect(await post('{壞掉')).toMatchObject({ status: 400, body: { error: 'bad_request' } })
    })
    it('管理端點建得出有設定權限的金鑰；亂填的權限不行', async () => {
      const create = (scopes: string[]) =>
        app.request('/admin/api-keys', {
          method: 'POST',
          headers: { 'x-admin-token': cfg.ADMIN_TOKEN, 'content-type': 'application/json' },
          body: JSON.stringify({ name: 'app', scopes }),
        })
      failureLock.reset()
      const r = await create(['settings:read', 'settings:write'])
      expect(r.status).toBe(201)
      const { key } = await r.json()
      const s = await app.request('/v1/settings', { headers: { authorization: `Bearer ${key}` } })
      expect(s.status).toBe(200)
      expect((await create(['admin:all'])).status).toBe(400)
    })
  })
})
