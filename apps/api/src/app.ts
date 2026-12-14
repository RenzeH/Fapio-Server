import { buildQrPayload } from '@fapio/core'
import type { PrismaClient } from '@fapio/db'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { HTTPException } from 'hono/http-exception'
import { requestId } from 'hono/request-id'
import { secureHeaders } from 'hono/secure-headers'
import { z } from 'zod'
import { createAllowanceSchema, createAllowanceService } from './allowance-service.js'
import { type AuthedKey, apiKeyAuth, failureLock, generateApiKey, ipLimiter } from './auth.js'
import type { Config } from './config.js'
import { createInvoiceSchema, InvoiceError, makeInvoiceService } from './invoice-service.js'
import { createPeriodService } from './period-service.js'
import {
  clientIp,
  isValidTaxId,
  KeyedLock,
  safeEqual,
  setTrustCloudflare,
  sha256Hex,
} from './security.js'
import { databaseSize, diskUsage, invoiceCounts, pendingFiles } from './server-status.js'
import { clearSettingsCache, getSettings } from './settings.js'
import { validate } from './validate.js'

/** 版本號：/health 與 /v1/me 都用這一個，改一處就好 */
const VERSION = '0.3.2'

type Env = { Variables: { apiKey: AuthedKey; requestId: string } }

/** 外部系統給的冪等鍵 */
const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{8,128}$/

const CUID = /^[a-z0-9]{20,32}$/

export function createApp(prisma: PrismaClient, cfg: Config) {
  setTrustCloudflare(cfg.TRUST_CLOUDFLARE)
  const app = new Hono<Env>()
  const issueLock = new KeyedLock()
  const svc = makeInvoiceService(prisma, cfg)
  const allowances = createAllowanceService(prisma, cfg)
  const periods = createPeriodService(prisma, cfg)

  // ---- 全域防護 ----
  app.use('*', requestId())
  app.use(
    '*',
    secureHeaders({
      xFrameOptions: 'DENY',
      referrerPolicy: 'no-referrer',
      contentSecurityPolicy: { defaultSrc: ["'none'"] },
    }),
  )
  app.use('*', async (c, next) => {
    // 這是給程式用的 API：不做 CORS（瀏覽器跨網域一律擋）、回應不快取
    c.header('cache-control', 'no-store')
    c.header('x-request-id', c.get('requestId'))
    // 每個來源 IP 的總量上限（在金鑰驗證之前就擋，讓亂打的人連資料庫都碰不到）
    const { ip } = clientIp(c)
    const wait = ipLimiter.check(`ip:${ip}`, cfg.RATE_LIMIT_IP_PER_MINUTE)
    if (wait) {
      c.header('retry-after', String(wait))
      return c.json({ error: 'rate_limited', message: '請求太頻繁' }, 429)
    }
    await next()
  })
  app.use(
    '*',
    bodyLimit({
      maxSize: cfg.MAX_BODY_BYTES,
      onError: (c) => c.json({ error: 'payload_too_large', message: '請求內容太大' }, 413),
    }),
  )

  app.onError((err, c) => {
    if (err instanceof InvoiceError)
      return c.json({ error: err.code, message: err.message }, err.status as 400)
    // 框架自己丟的 4xx（例如 body 不是合法 JSON）是對方的問題，不要回成 500
    if (err instanceof HTTPException && err.status < 500)
      return c.json({ error: 'bad_request', message: '請求內容不是合法的 JSON' }, err.status)
    // 不把 stack 或內部訊息回給外面，只留 request id 讓我們對 log
    console.error(`[${c.get('requestId')}]`, err instanceof Error ? err.message : err)
    return c.json({ error: 'internal', message: '伺服器錯誤', requestId: c.get('requestId') }, 500)
  })
  app.notFound((c) => c.json({ error: 'not_found' }, 404))

  app.get('/health', async (c) => {
    let db = 'ok'
    try {
      await prisma.$queryRaw`SELECT 1`
    } catch {
      db = 'down'
    }
    return c.json(
      {
        status: db === 'ok' ? 'ok' : 'degraded',
        db,
        version: VERSION,
        time: new Date().toISOString(),
      },
      db === 'ok' ? 200 : 503,
    )
  })

  // ---- admin：只允許從機器本機打（SSH 進去 curl 127.0.0.1），經 Cloudflare 進來的看起來像不存在 ----
  const admin = new Hono<Env>()
  admin.use('*', async (c, next) => {
    const { ip, local } = clientIp(c)
    if (!cfg.ADMIN_ALLOW_REMOTE && !local) return c.json({ error: 'not_found' }, 404)
    const lockedFor = failureLock.locked(`admin:${ip}`)
    if (lockedFor) {
      c.header('retry-after', String(lockedFor))
      return c.json({ error: 'too_many_failures' }, 429)
    }
    const tok = c.req.header('x-admin-token') ?? ''
    if (!tok || !safeEqual(tok, cfg.ADMIN_TOKEN)) {
      failureLock.fail(`admin:${ip}`)
      return c.json({ error: 'unauthorized' }, 401)
    }
    await next()
  })
  admin.post(
    '/api-keys',
    validate(
      'json',
      z.object({
        name: z.string().min(1).max(60),
        env: z.enum(['live', 'test']).default('live'),
        scopes: z
          .array(
            z.enum([
              'invoice:write',
              'invoice:read',
              'track:read',
              'track:write',
              'settings:read',
              'settings:write',
            ]),
          )
          .min(1)
          .optional(),
        expiresInDays: z.number().int().min(1).max(730).optional(),
        ipAllowlist: z
          .array(z.string().regex(/^\d{1,3}(\.\d{1,3}){3}(\/\d{1,2})?$/))
          .max(20)
          .optional(),
        rateLimitPerMinute: z.number().int().min(1).max(6000).optional(),
      }),
    ),
    async (c) => {
      const b = c.req.valid('json')
      const k = generateApiKey(b.env)
      const row = await prisma.apiKey.create({
        data: {
          name: b.name,
          prefix: k.prefix,
          keyHash: k.keyHash,
          ...(b.scopes ? { scopes: b.scopes } : {}),
          ...(b.expiresInDays
            ? { expiresAt: new Date(Date.now() + b.expiresInDays * 86_400_000) }
            : {}),
          ...(b.ipAllowlist ? { ipAllowlist: b.ipAllowlist } : {}),
          ...(b.rateLimitPerMinute ? { rateLimitPerMinute: b.rateLimitPerMinute } : {}),
        },
      })
      await prisma.auditLog.create({
        data: {
          actor: 'admin',
          ip: clientIp(c).ip,
          action: 'apikey.create',
          target: row.prefix,
          detail: b.name,
        },
      })
      return c.json(
        {
          id: row.id,
          name: row.name,
          prefix: row.prefix,
          scopes: row.scopes,
          expiresAt: row.expiresAt,
          ipAllowlist: row.ipAllowlist,
          rateLimitPerMinute: row.rateLimitPerMinute,
          key: k.plaintext,
          note: '明碼只顯示這一次',
        },
        201,
      )
    },
  )
  admin.get('/api-keys', async (c) => {
    const rows = await prisma.apiKey.findMany({
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        name: true,
        prefix: true,
        scopes: true,
        expiresAt: true,
        ipAllowlist: true,
        rateLimitPerMinute: true,
        createdAt: true,
        lastUsedAt: true,
        revokedAt: true,
      },
    })
    return c.json({ data: rows })
  })
  admin.post('/api-keys/:id/revoke', async (c) => {
    const id = c.req.param('id') ?? ''
    if (!CUID.test(id)) return c.json({ error: 'bad_id' }, 400)
    const row = await prisma.apiKey
      .update({ where: { id }, data: { revokedAt: new Date() } })
      .catch(() => null)
    if (!row) return c.json({ error: 'not_found' }, 404)
    await prisma.auditLog.create({
      data: { actor: 'admin', ip: clientIp(c).ip, action: 'apikey.revoke', target: row.prefix },
    })
    return c.json({ id: row.id, prefix: row.prefix, revokedAt: row.revokedAt })
  })
  /** 金鑰晚到時補簽：把還沒有 QR 的發票重算並存起來（只補缺的，不覆蓋已有的） */
  admin.post('/qr/backfill', async (c) => {
    const s = await getSettings(prisma, cfg)
    if (!s.qrAesKey) return c.json({ error: 'no_qr_key', message: '尚未設定 QR_AES_KEY' }, 400)
    const rows = await prisma.invoice.findMany({
      where: { qrLeft: null },
      include: { items: { orderBy: { seq: 'asc' } } },
      orderBy: { issuedAt: 'asc' },
      take: 1000,
    })
    let done = 0
    const failed: string[] = []
    for (const inv of rows) {
      try {
        const qr = buildQrPayload({
          invoiceNumber: inv.number,
          invoiceDate: inv.invoiceDate,
          randomCode: inv.randomCode,
          salesAmount: inv.salesAmount,
          totalAmount: inv.totalAmount,
          buyerTaxId: inv.buyerTaxId,
          sellerTaxId: s.sellerTaxId,
          items: inv.items.map((i) => ({
            description: i.description,
            quantity: Number(i.quantity),
            unitPrice: Number(i.unitPrice),
          })),
          aesKeyHex: s.qrAesKey,
        })
        await prisma.invoice.update({
          where: { id: inv.id },
          data: { qrLeft: qr.left, qrRight: qr.right },
        })
        done++
      } catch {
        failed.push(inv.number)
      }
    }
    await prisma.auditLog.create({
      data: { actor: 'admin', ip: clientIp(c).ip, action: 'qr.backfill', target: String(done) },
    })
    return c.json({ scanned: rows.length, done, failed })
  })
  admin.get(
    '/audit',
    validate('query', z.object({ limit: z.coerce.number().int().min(1).max(500).default(100) })),
    async (c) => {
      const rows = await prisma.auditLog.findMany({
        orderBy: { at: 'desc' },
        take: c.req.valid('query').limit,
      })
      return c.json({ data: rows })
    },
  )
  app.route('/admin', admin)

  const v1 = new Hono<Env>()

  // ---- 這把金鑰是誰 ----
  /**
   * 給串接的人（與 App 設定頁）確認手上的金鑰能做什麼：權限、速率上限、到期日。
   * 不需要任何 scope，只要金鑰有效就回。刻意不回傳金鑰本身，只回前綴。
   */
  v1.get('/me', apiKeyAuth(prisma, null), async (c) => {
    const key = c.get('apiKey')
    const s = await getSettings(prisma, cfg)
    return c.json({
      key: {
        name: key.name,
        prefix: key.prefix,
        scopes: key.scopes,
        rateLimitPerMinute: key.rateLimitPerMinute,
        expiresAt: key.expiresAt,
        lastUsedAt: key.lastUsedAt,
        createdAt: key.createdAt,
      },
      seller: { taxId: s.sellerTaxId, name: s.sellerName },
      server: { version: VERSION, qrSigning: Boolean(s.qrAesKey) },
    })
  })

  // ---- 伺服器設定（App 用）----
  /**
   * 讀設定。永遠不回傳 QRCode 金鑰本身，只說有沒有設定。
   * `overridden` 列出哪些欄位是資料庫（App 改的）在生效，其餘來自環境變數。
   */
  v1.get('/settings', apiKeyAuth(prisma, 'settings:read'), async (c) => {
    const s = await getSettings(prisma, cfg)
    return c.json({
      seller: {
        taxId: s.sellerTaxId,
        name: s.sellerName,
        address: s.sellerAddress ?? null,
        personInCharge: s.sellerPersonInCharge ?? null,
        email: s.sellerEmail ?? null,
      },
      qr: { configured: Boolean(s.qrAesKey) },
      overridden: s.overridden,
      updatedAt: s.updatedAt,
    })
  })

  /**
   * 改設定。只改有帶的欄位；帶空字串＝清掉那個覆寫，退回環境變數的值。
   * 改賣方統編會直接影響之後每一張發票，所以走獨立的 settings:write 權限，
   * 預設金鑰沒有這個權限（POS 那種金鑰不該能改賣方是誰）。
   */
  v1.patch(
    '/settings',
    apiKeyAuth(prisma, 'settings:write'),
    validate(
      'json',
      z.object({
        sellerName: z.string().max(60).optional(),
        sellerTaxId: z
          .string()
          .regex(/^(\d{8})?$/, '統一編號須為 8 位數字')
          .optional(),
        sellerAddress: z.string().max(200).optional(),
        sellerPersonInCharge: z.string().max(60).optional(),
        sellerEmail: z.union([z.string().email(), z.literal('')]).optional(),
        qrAesKey: z
          .string()
          .regex(/^([0-9a-fA-F]{32})?$/, 'QRCode 金鑰須為 32 個十六進位字元')
          .optional(),
      }),
    ),
    async (c) => {
      const key = c.get('apiKey')
      const body = c.req.valid('json')
      if (body.sellerTaxId && !isValidTaxId(body.sellerTaxId))
        return c.json({ error: 'bad_tax_id', message: '統一編號檢核碼不正確' }, 400)
      // 空字串＝清掉覆寫，回到環境變數
      const data: Record<string, string | null> = {}
      for (const [k, v] of Object.entries(body)) if (v !== undefined) data[k] = v === '' ? null : v
      if (Object.keys(data).length === 0)
        return c.json({ error: 'nothing_to_update', message: '沒有要更新的欄位' }, 400)
      await prisma.serverSetting.upsert({
        where: { id: 'singleton' },
        create: { id: 'singleton', ...data, updatedByKeyId: key.id },
        update: { ...data, updatedByKeyId: key.id },
      })
      clearSettingsCache()
      await prisma.auditLog.create({
        data: {
          actor: `api-key:${key.prefix}`,
          apiKeyId: key.id,
          ip: key.ip,
          action: 'settings.update',
          // 只記欄位名，不記值 —— 金鑰不能進 log
          detail: Object.keys(data).join(','),
        },
      })
      const s = await getSettings(prisma, cfg)
      return c.json({
        seller: {
          taxId: s.sellerTaxId,
          name: s.sellerName,
          address: s.sellerAddress ?? null,
          personInCharge: s.sellerPersonInCharge ?? null,
          email: s.sellerEmail ?? null,
        },
        qr: { configured: Boolean(s.qrAesKey) },
        overridden: s.overridden,
        updatedAt: s.updatedAt,
      })
    },
  )

  /**
   * 伺服器狀態：版本、資料庫大小、磁碟剩多少、Turnkey 目錄積了幾個檔、上一次上傳成功是什麼時候。
   * 這是 App 設定頁那塊「伺服器現在怎麼樣」的資料來源；唯讀，用 invoice:read 就好。
   */
  v1.get('/server/status', apiKeyAuth(prisma, 'invoice:read'), async (c) => {
    const [dbSize, disk, dirs, counts, lastUpload] = await Promise.all([
      databaseSize(prisma),
      diskUsage(cfg.TURNKEY_B2C_SRC_DIR),
      pendingFiles(cfg),
      invoiceCounts(prisma),
      prisma.invoice.findFirst({
        where: { uploadedAt: { not: null } },
        orderBy: { uploadedAt: 'desc' },
        select: { uploadedAt: true, number: true },
      }),
    ])
    const s = await getSettings(prisma, cfg)
    return c.json({
      server: { version: VERSION, time: new Date().toISOString(), qrSigning: Boolean(s.qrAesKey) },
      database: dbSize,
      disk,
      turnkey: {
        ...dirs,
        lastUploadAt: lastUpload?.uploadedAt ?? null,
        lastUploadNumber: lastUpload?.number ?? null,
      },
      invoices: counts,
    })
  })

  // ---- 發票 ----
  v1.post(
    '/invoices',
    apiKeyAuth(prisma, 'invoice:write'),
    validate('json', createInvoiceSchema),
    async (c) => {
      const key = c.get('apiKey')
      const body = c.req.valid('json')
      // 冪等：外部系統重送同一個 Idempotency-Key，回同一張，不燒第二個號碼
      const idem = c.req.header('idempotency-key')
      if (idem !== undefined && !IDEMPOTENCY_KEY.test(idem))
        return c.json(
          { error: 'bad_idempotency_key', message: 'Idempotency-Key 須為 8 到 128 個英數字' },
          400,
        )
      const reqHash = sha256Hex(JSON.stringify(body))
      const issue = async () => {
        if (idem) {
          const prev = await prisma.idempotencyKey.findUnique({
            where: { apiKeyId_key: { apiKeyId: key.id, key: idem } },
          })
          if (prev) {
            if (prev.requestHash !== reqHash)
              return c.json(
                { error: 'idempotency_conflict', message: '同一個 Idempotency-Key 但內容不同' },
                422,
              )
            const inv = await prisma.invoice.findUnique({
              where: { number: prev.invoiceNumber },
              include: { items: true },
            })
            if (inv) return c.json({ ...serialize(inv), replayed: true }, 200)
          }
        }
        const inv = await svc.create(
          body,
          key.id,
          new Date(),
          idem ? { apiKeyId: key.id, key: idem, requestHash: reqHash } : null,
        )
        await prisma.auditLog.create({
          data: {
            actor: `api-key:${key.prefix}`,
            apiKeyId: key.id,
            ip: key.ip,
            action: 'invoice.issue',
            target: inv.number,
            detail: `${inv.totalAmount}`,
          },
        })
        return c.json(serialize(inv), 201)
      }
      // 同一個鍵同時送兩次時排隊處理，第二個才查得到第一個開好的那張
      return idem ? issueLock.run(`${key.id}:${idem}`, issue) : issue()
    },
  )

  v1.get(
    '/invoices',
    apiKeyAuth(prisma, 'invoice:read'),
    validate(
      'query',
      z.object({
        status: z.enum(['issued', 'queued', 'uploaded', 'failed', 'voided']).optional(),
        period: z
          .string()
          .regex(/^\d{4}-\d{2}$/)
          .optional(),
        q: z.string().max(60).optional(),
        limit: z.coerce.number().int().min(1).max(200).default(30),
        cursor: z.string().regex(CUID).optional(),
      }),
    ),
    async (c) => {
      const { status, period, q, limit, cursor } = c.req.valid('query')
      const rows = await prisma.invoice.findMany({
        where: {
          ...(status ? { status } : {}),
          ...(period ? { period } : {}),
          ...(q
            ? {
                OR: [
                  { number: { contains: q.toUpperCase() } },
                  { buyerName: { contains: q } },
                  { buyerTaxId: { contains: q } },
                  { carrierId1: { contains: q } },
                ],
              }
            : {}),
        },
        orderBy: { issuedAt: 'desc' },
        take: limit + 1,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        include: { items: true },
      })
      const next = rows.length > limit ? rows[limit]?.id : null
      return c.json({ data: rows.slice(0, limit).map(serialize), nextCursor: next })
    },
  )

  const NUMBER = z.string().regex(/^[A-Za-z]{2}\d{8}$/)
  v1.get('/invoices/:number', apiKeyAuth(prisma, 'invoice:read'), async (c) => {
    const p = NUMBER.safeParse(c.req.param('number'))
    if (!p.success) return c.json({ error: 'bad_number', message: '發票號碼格式不對' }, 400)
    const inv = await prisma.invoice.findUnique({
      where: { number: p.data.toUpperCase() },
      include: { items: true, logs: { orderBy: { at: 'asc' } } },
    })
    if (!inv) return c.json({ error: 'not_found', message: '找不到這張發票' }, 404)
    return c.json({
      ...serialize(inv),
      logs: inv.logs.map((l) => ({ kind: l.kind, ok: l.ok, message: l.message, at: l.at })),
    })
  })

  v1.post(
    '/invoices/:number/void',
    apiKeyAuth(prisma, 'invoice:write'),
    validate('json', z.object({ reason: z.string().min(1).max(20) })),
    async (c) => {
      const p = NUMBER.safeParse(c.req.param('number'))
      if (!p.success) return c.json({ error: 'bad_number', message: '發票號碼格式不對' }, 400)
      const key = c.get('apiKey')
      const r = await svc.voidInvoice(p.data.toUpperCase(), c.req.valid('json').reason, key.id)
      await prisma.auditLog.create({
        data: {
          actor: `api-key:${key.prefix}`,
          apiKeyId: key.id,
          ip: key.ip,
          action: 'invoice.void',
          target: r.invoice.number,
          detail: c.req.valid('json').reason,
        },
      })
      return c.json({ ...serialize(r.invoice), sentF0501: r.sentF0501 })
    },
  )

  // ---- 折讓證明單（G0401／G0501）----
  //
  // 權限沿用 invoice:write／invoice:read：折讓是發票的延伸，
  // 另開 scope 會讓現有金鑰全部失效。

  const ALLOWANCE_NO = z.string().regex(/^\d{1,16}$/)

  v1.post(
    '/allowances',
    apiKeyAuth(prisma, 'invoice:write'),
    validate('json', createAllowanceSchema),
    async (c) => {
      const key = c.get('apiKey')
      const body = c.req.valid('json')
      const header = c.req.header('idempotency-key')
      if (header !== undefined && !IDEMPOTENCY_KEY.test(header))
        return c.json(
          { error: 'bad_idempotency_key', message: 'Idempotency-Key 須為 8 到 128 個英數字' },
          400,
        )
      // 跟發票共用同一張表（單號記在 invoiceNumber 欄）。加前綴，同一個鍵用在發票和折讓才不會撞在一起
      const idem = header ? `allowance:${header}` : null
      const requestHash = sha256Hex(JSON.stringify(body))
      const issue = async () => {
        if (idem) {
          const prev = await prisma.idempotencyKey.findUnique({
            where: { apiKeyId_key: { apiKeyId: key.id, key: idem } },
          })
          if (prev) {
            if (prev.requestHash !== requestHash)
              return c.json(
                { error: 'idempotency_conflict', message: '同一個 Idempotency-Key 但內容不同' },
                422,
              )
            const a = await prisma.allowance.findUnique({
              where: { number: prev.invoiceNumber },
              include: { items: true },
            })
            if (a) return c.json({ ...serializeAllowance(a), replayed: true }, 200)
          }
        }
        const a = await allowances.create(
          body,
          key.id,
          new Date(),
          idem ? { apiKeyId: key.id, key: idem, requestHash } : null,
        )
        await prisma.auditLog.create({
          data: {
            actor: `api-key:${key.prefix}`,
            apiKeyId: key.id,
            ip: key.ip,
            action: 'allowance.issue',
            target: a.number,
            detail: `${a.totalAmount + a.taxAmount}`,
          },
        })
        return c.json(serializeAllowance(a), 201)
      }
      return idem ? issueLock.run(`${key.id}:${idem}`, issue) : issue()
    },
  )

  v1.get(
    '/allowances',
    apiKeyAuth(prisma, 'invoice:read'),
    validate(
      'query',
      z.object({
        status: z.enum(['issued', 'queued', 'uploaded', 'failed', 'voided']).optional(),
        period: z
          .string()
          .regex(/^\d{4}-\d{2}$/)
          .optional(),
        /** 原發票號碼或買方 */
        q: z.string().max(60).optional(),
        limit: z.coerce.number().int().min(1).max(200).default(30),
        cursor: z.string().regex(CUID).optional(),
      }),
    ),
    async (c) => {
      const { status, period, q, limit, cursor } = c.req.valid('query')
      const rows = await prisma.allowance.findMany({
        where: {
          ...(status ? { status } : {}),
          ...(period ? { period } : {}),
          ...(q
            ? {
                OR: [
                  { number: { contains: q } },
                  { buyerName: { contains: q } },
                  { buyerTaxId: { contains: q } },
                  { items: { some: { originalInvoiceNumber: { contains: q.toUpperCase() } } } },
                ],
              }
            : {}),
        },
        orderBy: { issuedAt: 'desc' },
        take: limit + 1,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        include: { items: true },
      })
      const next = rows.length > limit ? rows[limit]?.id : null
      return c.json({ data: rows.slice(0, limit).map(serializeAllowance), nextCursor: next })
    },
  )

  v1.get('/allowances/:number', apiKeyAuth(prisma, 'invoice:read'), async (c) => {
    const p = ALLOWANCE_NO.safeParse(c.req.param('number'))
    if (!p.success) return c.json({ error: 'bad_number', message: '折讓單號格式不對' }, 400)
    const a = await prisma.allowance.findUnique({
      where: { number: p.data },
      include: { items: true, logs: { orderBy: { at: 'asc' } } },
    })
    if (!a) return c.json({ error: 'not_found', message: '找不到這張折讓證明單' }, 404)
    return c.json({
      ...serializeAllowance(a),
      logs: a.logs.map((l) => ({ kind: l.kind, ok: l.ok, message: l.message, at: l.at })),
    })
  })

  v1.post(
    '/allowances/:number/void',
    apiKeyAuth(prisma, 'invoice:write'),
    validate('json', z.object({ reason: z.string().min(1).max(20) })),
    async (c) => {
      const p = ALLOWANCE_NO.safeParse(c.req.param('number'))
      if (!p.success) return c.json({ error: 'bad_number', message: '折讓單號格式不對' }, 400)
      const key = c.get('apiKey')
      const reason = c.req.valid('json').reason
      const r = await allowances.voidAllowance(p.data, reason, key.id)
      await prisma.auditLog.create({
        data: {
          actor: `api-key:${key.prefix}`,
          apiKeyId: key.id,
          ip: key.ip,
          action: 'allowance.void',
          target: r.allowance.number,
          detail: reason,
        },
      })
      return c.json({ ...serializeAllowance(r.allowance), sentG0501: r.sentG0501 })
    },
  )

  // ---- 期末、平台下載檔與申報 ----

  const PERIOD = z.string().regex(/^\d{4}-\d{2}$/, '期別格式 YYYY-MM（期首月）')

  /** 期末空白未使用字軌（E0402）。dryRun=1 只看要報哪些號碼，不寫檔 */
  v1.post(
    '/periods/:period/blank-tracks',
    apiKeyAuth(prisma, 'track:write'),
    validate(
      'query',
      z.object({
        dryRun: z
          .enum(['1', 'true', '0', 'false'])
          .default('false')
          .transform((v) => v === '1' || v === 'true'),
      }),
    ),
    async (c) => {
      const p = PERIOD.safeParse(c.req.param('period'))
      if (!p.success)
        return c.json({ error: 'bad_period', message: p.error.issues[0]?.message }, 400)
      const key = c.get('apiKey')
      const r = await periods.buildBlankTracks(p.data, c.req.valid('query').dryRun)
      if (!r.dryRun)
        await prisma.auditLog.create({
          data: {
            actor: `api-key:${key.prefix}`,
            apiKeyId: key.id,
            ip: key.ip,
            action: 'period.blank-tracks',
            target: p.data,
            detail: `${r.unusedCount} 號`,
          },
        })
      return c.json({
        period: r.period,
        yearMonth: r.yearMonth,
        dryRun: r.dryRun,
        unusedCount: r.unusedCount,
        files: r.files.map((f) => ({ track: f.track, ranges: f.ranges, path: f.path ?? null })),
      })
    },
  )

  /** 匯入平台配號檔（E0501）。body 直接給 XML 字串 */
  v1.post(
    '/tracks/import',
    apiKeyAuth(prisma, 'track:write'),
    validate('json', z.object({ xml: z.string().min(1).max(2_000_000) })),
    async (c) => {
      const key = c.get('apiKey')
      const r = await periods.importAssignedTracks(c.req.valid('json').xml)
      await prisma.auditLog.create({
        data: {
          actor: `api-key:${key.prefix}`,
          apiKeyId: key.id,
          ip: key.ip,
          action: 'track.import',
          target: r.map((x) => x.track).join(','),
          detail: `${r.reduce((s, x) => s + x.count, 0)} 號`,
        },
      })
      return c.json({ segments: r }, 201)
    },
  )

  /** 手動觸發掃描 Turnkey 下載目錄（平常由排程做） */
  v1.post('/downloads/sync', apiKeyAuth(prisma, 'invoice:write'), async (c) => {
    if (!cfg.TURNKEY_DOWNLOAD_DIR)
      return c.json({ error: 'not_configured', message: '沒有設定 TURNKEY_DOWNLOAD_DIR' }, 409)
    const r = await periods.syncDownloads(cfg.TURNKEY_DOWNLOAD_DIR)
    return c.json(r)
  })

  /** 進項發票 */
  v1.get(
    '/incoming/invoices',
    apiKeyAuth(prisma, 'invoice:read'),
    validate(
      'query',
      z.object({
        period: PERIOD.optional(),
        q: z.string().max(60).optional(),
        limit: z.coerce.number().int().min(1).max(200).default(30),
        cursor: z.string().regex(CUID).optional(),
      }),
    ),
    async (c) => {
      const { period, q, limit, cursor } = c.req.valid('query')
      const rows = await prisma.incomingInvoice.findMany({
        where: {
          ...(period ? { period } : {}),
          ...(q
            ? {
                OR: [
                  { invoiceNumber: { contains: q.toUpperCase() } },
                  { sellerName: { contains: q } },
                  { sellerId: { contains: q } },
                ],
              }
            : {}),
        },
        orderBy: { invoiceDate: 'desc' },
        take: limit + 1,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        include: { items: true },
      })
      const next = rows.length > limit ? rows[limit]?.id : null
      return c.json({
        data: rows.slice(0, limit).map((r) => ({
          invoiceNumber: r.invoiceNumber,
          invoiceDate: r.invoiceDate,
          period: r.period,
          seller: { identifier: r.sellerId, name: r.sellerName ?? undefined },
          amounts: { sales: r.salesAmount, tax: r.taxAmount, total: r.totalAmount },
          deductible: r.deductible,
          items: r.items.map((i) => ({
            seq: i.seq,
            description: i.description,
            quantity: Number(i.quantity),
            unitPrice: Number(i.unitPrice),
            amount: i.amount,
          })),
        })),
        nextCursor: next,
      })
    },
  )

  /** 這張進項能不能扣抵（交際應酬之類要改成不可扣抵） */
  v1.patch(
    '/incoming/invoices/:number',
    apiKeyAuth(prisma, 'invoice:write'),
    validate('json', z.object({ deductible: z.boolean() })),
    async (c) => {
      const number = c.req.param('number').toUpperCase()
      const exists = await prisma.incomingInvoice.findUnique({ where: { invoiceNumber: number } })
      if (!exists) return c.json({ error: 'not_found', message: '找不到這張進項發票' }, 404)
      const r = await prisma.incomingInvoice.update({
        where: { invoiceNumber: number },
        data: { deductible: c.req.valid('json').deductible },
      })
      return c.json({ invoiceNumber: r.invoiceNumber, deductible: r.deductible })
    },
  )

  /** 進項折讓 */
  v1.get(
    '/incoming/allowances',
    apiKeyAuth(prisma, 'invoice:read'),
    validate('query', z.object({ period: PERIOD.optional() })),
    async (c) => {
      const { period } = c.req.valid('query')
      const rows = await prisma.incomingAllowance.findMany({
        where: period ? { period } : {},
        orderBy: { allowanceDate: 'desc' },
        take: 200,
      })
      return c.json({
        data: rows.map((r) => ({
          allowanceNumber: r.allowanceNumber,
          allowanceDate: r.allowanceDate,
          period: r.period,
          sellerId: r.sellerId,
          amounts: { total: r.totalAmount, tax: r.taxAmount },
        })),
      })
    },
  )

  /** 中獎清冊 */
  v1.get(
    '/prizes',
    apiKeyAuth(prisma, 'invoice:read'),
    validate(
      'query',
      z.object({
        yearMonth: z
          .string()
          .regex(/^\d{5}$/)
          .optional(),
      }),
    ),
    async (c) => {
      const { yearMonth } = c.req.valid('query')
      const rows = await prisma.prize.findMany({
        where: yearMonth ? { yearMonth } : {},
        orderBy: [{ yearMonth: 'desc' }, { prizeAmount: 'desc' }],
        take: 500,
      })
      return c.json({
        data: rows.map((r) => ({
          invoiceNumber: r.invoiceNumber,
          yearMonth: r.yearMonth,
          invoiceDate: r.invoiceDate,
          prizeType: r.prizeType,
          prizeAmount: r.prizeAmount,
          totalAmount: r.totalAmount,
          carrier: r.carrierType ? { type: r.carrierType, id: r.carrierId1 } : null,
          notifiedAt: r.notifiedAt,
        })),
        totalPrizeAmount: rows.reduce((s, r) => s + r.prizeAmount, 0),
      })
    },
  )

  /** 標記已通知買方（我們不主動寄信，這是給人工記錄用的） */
  v1.post(
    '/prizes/:number/notified',
    apiKeyAuth(prisma, 'invoice:write'),
    validate('json', z.object({ prizeType: z.string().min(1).max(4) })),
    async (c) => {
      const number = c.req.param('number').toUpperCase()
      const { prizeType } = c.req.valid('json')
      const exists = await prisma.prize.findUnique({
        where: { invoiceNumber_prizeType: { invoiceNumber: number, prizeType } },
      })
      if (!exists) return c.json({ error: 'not_found', message: '找不到這筆中獎紀錄' }, 404)
      const r = await prisma.prize.update({
        where: { invoiceNumber_prizeType: { invoiceNumber: number, prizeType } },
        data: { notifiedAt: new Date() },
      })
      return c.json({ invoiceNumber: r.invoiceNumber, notifiedAt: r.notifiedAt })
    },
  )

  /** 401 試算 */
  v1.get('/tax/vat/:period', apiKeyAuth(prisma, 'invoice:read'), async (c) => {
    const p = PERIOD.safeParse(c.req.param('period'))
    if (!p.success) return c.json({ error: 'bad_period', message: '期別格式 YYYY-MM' }, 400)
    return c.json(await periods.vatReturn(p.data))
  })

  /** 申報要用、但我們拿不到的數字（上期留抵、非電子發票進項） */
  v1.patch(
    '/tax/vat/:period',
    apiKeyAuth(prisma, 'invoice:write'),
    validate(
      'json',
      z.object({
        previousCredit: z.number().int().min(0).optional(),
        otherPurchase: z.number().int().min(0).optional(),
        otherPurchaseTax: z.number().int().min(0).optional(),
        nonDeductible: z.number().int().min(0).optional(),
        note: z.string().max(200).optional(),
      }),
    ),
    async (c) => {
      const p = PERIOD.safeParse(c.req.param('period'))
      if (!p.success) return c.json({ error: 'bad_period', message: '期別格式 YYYY-MM' }, 400)
      const body = c.req.valid('json')
      await prisma.vatPeriod.upsert({
        where: { period: p.data },
        create: { period: p.data, ...body },
        update: body,
      })
      return c.json(await periods.vatReturn(p.data))
    },
  )

  // ---- 字軌 ----
  v1.get(
    '/tracks',
    apiKeyAuth(prisma, 'track:read'),
    validate(
      'query',
      z.object({
        period: z
          .string()
          .regex(/^\d{4}-\d{2}$/)
          .optional(),
      }),
    ),
    async (c) => {
      const { period } = c.req.valid('query')
      const segs = await prisma.trackSegment.findMany({
        where: period ? { period } : {},
        orderBy: [{ period: 'desc' }, { prefix: 'asc' }, { start: 'asc' }],
      })
      const counts = await prisma.trackNumber.groupBy({
        by: ['segmentId', 'state'],
        _count: { _all: true },
        where: { segmentId: { in: segs.map((s) => s.id) } },
      })
      return c.json({
        data: segs.map((s) => {
          const by = (st: string) =>
            counts.find((x) => x.segmentId === s.id && x.state === st)?._count._all ?? 0
          const total = s.end - s.start + 1
          return {
            id: s.id,
            period: s.period,
            prefix: s.prefix,
            start: s.start,
            end: s.end,
            source: s.source,
            total,
            unused: by('unused'),
            used: total - by('unused'),
            voided: by('voided'),
          }
        }),
      })
    },
  )

  v1.post(
    '/tracks',
    apiKeyAuth(prisma, 'track:write'),
    validate(
      'json',
      z.object({
        prefix: z.string().regex(/^[A-Z]{2}$/),
        start: z.number().int().min(0).max(99_999_999),
        end: z.number().int().min(0).max(99_999_999),
        period: z.string().regex(/^\d{4}-\d{2}$/),
      }),
    ),
    async (c) => {
      const b = c.req.valid('json')
      if (b.end - b.start + 1 > 100_000)
        return c.json({ error: 'segment_too_large', message: '一段最多 10 萬號' }, 400)
      const key = c.get('apiKey')
      try {
        const seg = await svc.addTrackSegment(b.prefix, b.start, b.end, b.period)
        await prisma.auditLog.create({
          data: {
            actor: `api-key:${key.prefix}`,
            apiKeyId: key.id,
            ip: key.ip,
            action: 'track.add',
            target: `${b.prefix}${b.start}-${b.end}`,
            detail: b.period,
          },
        })
        return c.json(seg, 201)
      } catch (e) {
        if (e instanceof InvoiceError) throw e
        throw new InvoiceError(400, 'invalid_segment', e instanceof Error ? e.message : String(e))
      }
    },
  )

  // ---- 統計（總覽頁）----
  v1.get('/stats/overview', apiKeyAuth(prisma, 'invoice:read'), async (c) => {
    const now = new Date()
    const tpe = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Taipei',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
      .format(now)
      .replaceAll('-', '')
    const period = `${tpe.slice(0, 4)}-${String(((Number(tpe.slice(4, 6)) + 1) >> 1) * 2 - 1).padStart(2, '0')}`
    const live = { status: { not: 'voided' as const } }
    const [today, periodAgg, byStatus, tracks] = await Promise.all([
      prisma.invoice.aggregate({
        where: { invoiceDate: tpe, ...live },
        _count: { _all: true },
        _sum: { totalAmount: true },
      }),
      prisma.invoice.aggregate({
        where: { period, ...live },
        _count: { _all: true },
        _sum: { totalAmount: true },
      }),
      prisma.invoice.groupBy({ by: ['status'], where: { period }, _count: { _all: true } }),
      prisma.trackNumber.groupBy({ by: ['state'], where: { period }, _count: { _all: true } }),
    ])
    const st = (s: string) => byStatus.find((x) => x.status === s)?._count._all ?? 0
    const tk = (s: string) => tracks.find((x) => x.state === s)?._count._all ?? 0
    return c.json({
      period,
      today: { count: today._count._all, amount: today._sum.totalAmount ?? 0 },
      periodTotals: {
        count: periodAgg._count._all,
        amount: periodAgg._sum.totalAmount ?? 0,
        voided: st('voided'),
        queued: st('queued') + st('issued'),
        failed: st('failed'),
      },
      track: {
        unused: tk('unused'),
        used: tk('issued') + tk('uploaded') + tk('voided') + tk('allocated'),
      },
    })
  })

  app.route('/v1', v1)
  return app
}

function serializeAllowance(a: any) {
  return {
    number: a.number,
    status: a.status,
    period: a.period,
    allowanceDate: a.allowanceDate,
    issuedAt: a.issuedAt,
    buyer: { identifier: a.buyerTaxId, name: a.buyerName, email: a.buyerEmail ?? undefined },
    amounts: { total: a.totalAmount, tax: a.taxAmount, withTax: a.totalAmount + a.taxAmount },
    items: (a.items ?? []).map((i: any) => ({
      seq: i.seq,
      originalInvoiceNumber: i.originalInvoiceNumber,
      originalInvoiceDate: i.originalInvoiceDate,
      originalSeq: i.originalSeq ?? undefined,
      description: i.description,
      quantity: Number(i.quantity),
      unit: i.unit ?? undefined,
      unitPrice: Number(i.unitPrice),
      amount: i.amount,
      tax: i.tax,
      taxType: i.taxType,
    })),
    voidReason: a.voidReason ?? null,
    voidedAt: a.voidedAt ?? null,
    resultCode: a.resultCode ?? null,
    resultMessage: a.resultMessage ?? null,
  }
}

function serialize(inv: any) {
  return {
    number: inv.number,
    status: inv.status,
    period: inv.period,
    randomCode: inv.randomCode,
    invoiceDate: inv.invoiceDate,
    invoiceTime: inv.invoiceTime,
    issuedAt: inv.issuedAt,
    buyer: { identifier: inv.buyerTaxId, name: inv.buyerName, email: inv.buyerEmail ?? undefined },
    carrier: inv.carrierType ? { type: inv.carrierType, id: inv.carrierId1 } : null,
    npoban: inv.npoban ?? null,
    printMark: inv.printMark,
    taxType: inv.taxType,
    amounts: {
      sales: inv.salesAmount,
      tax: inv.taxAmount,
      total: inv.totalAmount,
      freeTax: inv.freeTaxAmount,
      zeroTax: inv.zeroTaxAmount,
    },
    items: (inv.items ?? []).map((i: any) => ({
      seq: i.seq,
      description: i.description,
      quantity: Number(i.quantity),
      unit: i.unit ?? undefined,
      unitPrice: Number(i.unitPrice),
      amount: i.amount,
    })),
    qrLeft: inv.qrLeft ?? null,
    qrRight: inv.qrRight ?? null,
    voidReason: inv.voidReason ?? null,
    voidedAt: inv.voidedAt ?? null,
    resultCode: inv.resultCode ?? null,
    resultMessage: inv.resultMessage ?? null,
  }
}
