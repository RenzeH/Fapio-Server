import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { PrismaClient } from '@fapio/db'
import type { Context, Next } from 'hono'
import { clientIp, FailureLock, ipAllowed, RateLimiter } from './security.js'

export const hashKey = (key: string) => createHash('sha256').update(key).digest('hex')

/** 產生一把新金鑰：明碼只回傳這一次。24 bytes 亂數 = 192 bit。 */
export function generateApiKey(env: 'live' | 'test' = 'live'): {
  plaintext: string
  prefix: string
  keyHash: string
} {
  const body = randomBytes(24).toString('base64url')
  const plaintext = `fap_${env}_${body}`
  return { plaintext, prefix: plaintext.slice(0, 13), keyHash: hashKey(plaintext) }
}

export interface AuthedKey {
  id: string
  name: string
  prefix: string
  scopes: string[]
  ip: string
  rateLimitPerMinute: number
  expiresAt: Date | null
  lastUsedAt: Date | null
  createdAt: Date
}

export const keyLimiter = new RateLimiter()
export const ipLimiter = new RateLimiter()
export const failureLock = new FailureLock()

/**
 * Bearer 金鑰驗證，全部 fail-closed：
 *  - 沒帶、格式不對、不存在、已撤銷、已到期、IP 不在允許清單、沒有 scope → 401/403
 *  - 同一 IP 猜錯太多次 → 429 鎖 15 分鐘（不管金鑰對不對）
 *  - 每把金鑰各自的每分鐘上限 → 429
 * 錯誤訊息刻意不區分「金鑰不存在」與「已撤銷」等細節。
 */
export function apiKeyAuth(prisma: PrismaClient, requiredScope: string | null) {
  return async (c: Context, next: Next) => {
    const { ip } = clientIp(c)
    const lockedFor = failureLock.locked(ip)
    if (lockedFor) {
      c.header('retry-after', String(lockedFor))
      return c.json({ error: 'too_many_failures', message: '驗證失敗次數過多，稍後再試' }, 429)
    }
    const header = c.req.header('authorization') ?? ''
    const m = /^Bearer\s+(fap_(?:live|test)_[A-Za-z0-9_-]{20,64})$/.exec(header)
    if (!m) {
      failureLock.fail(ip)
      return c.json({ error: 'unauthorized', message: '缺少或格式錯誤的 API 金鑰' }, 401)
    }
    const presented = hashKey(m[1] as string)
    const row = await prisma.apiKey.findUnique({ where: { keyHash: presented } })
    const now = new Date()
    const valid =
      row &&
      !row.revokedAt &&
      (!row.expiresAt || row.expiresAt > now) &&
      timingSafeEqual(Buffer.from(row.keyHash), Buffer.from(presented))
    if (!valid) {
      failureLock.fail(ip)
      return c.json({ error: 'unauthorized', message: '金鑰無效' }, 401)
    }
    if (!ipAllowed(ip, row.ipAllowlist)) {
      failureLock.fail(ip)
      await prisma.auditLog
        .create({
          data: {
            actor: `api-key:${row.prefix}`,
            apiKeyId: row.id,
            ip,
            action: 'auth.fail',
            ok: false,
            detail: 'ip 不在允許清單',
          },
        })
        .catch(() => {})
      return c.json({ error: 'forbidden', message: '這把金鑰不允許從這個位址使用' }, 403)
    }
    const wait = keyLimiter.check(`key:${row.id}`, row.rateLimitPerMinute)
    if (wait) {
      c.header('retry-after', String(wait))
      return c.json(
        {
          error: 'rate_limited',
          message: `超過這把金鑰的速率上限（每分鐘 ${row.rateLimitPerMinute} 次）`,
        },
        429,
      )
    }
    // requiredScope 為 null＝只要金鑰有效就放行（目前只有 /v1/me 這個自我查詢用）
    if (requiredScope !== null && !row.scopes.includes(requiredScope))
      return c.json({ error: 'forbidden', message: `這把金鑰沒有 ${requiredScope} 權限` }, 403)
    c.set('apiKey', {
      id: row.id,
      name: row.name,
      prefix: row.prefix,
      scopes: row.scopes,
      ip,
      rateLimitPerMinute: row.rateLimitPerMinute,
      expiresAt: row.expiresAt,
      lastUsedAt: row.lastUsedAt,
      createdAt: row.createdAt,
    } satisfies AuthedKey)
    // lastUsedAt 每 60 秒最多寫一次，避免每個請求都寫資料庫
    if (!row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() > 60_000)
      prisma.apiKey.update({ where: { id: row.id }, data: { lastUsedAt: now } }).catch(() => {})
    await next()
  }
}
