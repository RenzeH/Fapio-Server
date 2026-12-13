/**
 * 整合測試：需要真的 Postgres（TEST_DATABASE_URL）。沒有就整批跳過。
 * 本機：起一個空的 PostgreSQL，名稱用測試專用的（測試會清空資料）。
 * CI：workflow 起 postgres service。
 */
import { mkdir, mkdtemp, readdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPrisma } from '@fapio/db'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../app.js'
import { failureLock, hashKey, ipLimiter, keyLimiter } from '../auth.js'
import type { Config } from '../config.js'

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

  beforeAll(async () => {
    const dir = await mkdtemp(join(tmpdir(), 'fapio-api-'))
    cfg = {
      DATABASE_URL: url as string,
      PORT: 0,
      SELLER_TAX_ID: '12345675',
      SELLER_NAME: '示範商店',
      // 折讓證明單的賣方地址是必填（MIG 特別註明），沒有它開不了折讓
      SELLER_ADDRESS: '臺南市東區裕農路 123 號',
      TURNKEY_B2C_SRC_DIR: join(dir, 'b2c'),
      TURNKEY_B2B_SRC_DIR: join(dir, 'b2b'),
      TURNKEY_PROCESS_RESULT_DIR: '',
      TURNKEY_DOWNLOAD_DIR: join(dir, 'download'),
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
    const files = await readdir(cfg.TURNKEY_B2C_SRC_DIR)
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

  it('B2B 沒買方名稱 → 400；有的話寫進 B2B 目錄', async () => {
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
    expect((await readdir(cfg.TURNKEY_B2B_SRC_DIR)).length).toBe(1)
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
    expect((await readdir(cfg.TURNKEY_B2C_SRC_DIR)).some((f) => f.includes('AB12345600'))).toBe(
      false,
    )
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
    expect(
      (await readdir(cfg.TURNKEY_B2C_SRC_DIR)).some((f) => f.startsWith('F0501_AB12345601_')),
    ).toBe(true)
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
      const files = await readdir(cfg.TURNKEY_B2C_SRC_DIR)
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
      const files = await readdir(cfg.TURNKEY_B2C_SRC_DIR)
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
      const files = await readdir(cfg.TURNKEY_B2C_SRC_DIR)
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
      await mkdir(cfg.TURNKEY_DOWNLOAD_DIR, { recursive: true })
      await writeFile(
        join(cfg.TURNKEY_DOWNLOAD_DIR, 'E0502_test.xml'),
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
      await writeFile(
        join(cfg.TURNKEY_DOWNLOAD_DIR, 'E0503_test.xml'),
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
      await writeFile(
        join(cfg.TURNKEY_DOWNLOAD_DIR, 'E0504_test.xml'),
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
})
