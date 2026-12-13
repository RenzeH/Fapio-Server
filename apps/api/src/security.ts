import { createHash, timingSafeEqual } from 'node:crypto'
import type { Context } from 'hono'

/** 兩個字串做常數時間比較（先各自雜湊，長度不同也不會提早回傳） */
export function safeEqual(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a).digest()
  const hb = createHash('sha256').update(b).digest()
  return timingSafeEqual(ha, hb)
}

/** 請求經過反向代理時會多出來的標頭。有任何一個就不是「在機器上直接打」的。 */
const PROXY_HEADERS = [
  'cf-connecting-ip',
  'cf-ray',
  'forwarded',
  'via',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-real-ip',
]

/** 前面有沒有 Cloudflare。沒有的話 cf-connecting-ip 是對方自己填的，不能信。 */
let trustCloudflare = true
export function setTrustCloudflare(value: boolean) {
  trustCloudflare = value
}

/**
 * 取用戶端 IP。
 * origin 只綁 127.0.0.1，外面到不了；能直接連進來的只有同一台機器（含 Docker 橋接網段）。
 * 所以：連線來自 loopback 或私有網段、且帶 cf-connecting-ip → 是 cloudflared 轉進來的，信那個標頭；
 * 沒有任何代理標頭 → 是機器本機的請求（SSH 進去 curl）。x-forwarded-for 永遠不拿來當 IP，
 * 但只要出現就代表經過代理，不算本機（前面放 nginx、Caddy 時管理端點才不會被當成本機）。
 */
export function clientIp(c: Context): { ip: string; viaCloudflare: boolean; local: boolean } {
  const info = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)
    ?.incoming?.socket?.remoteAddress
  const remote = normalizeIp(info ?? '')
  const internal = remote === '' || isInternalIp(remote)
  const cf = c.req.header('cf-connecting-ip')
  if (internal && cf && trustCloudflare)
    return { ip: normalizeIp(cf), viaCloudflare: true, local: false }
  const proxied = PROXY_HEADERS.some((h) => c.req.header(h) !== undefined)
  return { ip: remote || 'unknown', viaCloudflare: false, local: internal && !proxied }
}

/** loopback、RFC1918 私有網段、IPv6 loopback／ULA */
export function isInternalIp(ip: string): boolean {
  if (ip === '::1' || ip.startsWith('fc') || ip.startsWith('fd')) return true
  const n = ipv4ToInt(ip)
  if (n === null) return false
  return (
    n >>> 24 === 127 ||
    n >>> 24 === 10 ||
    n >>> 20 === ((172 << 4) | 1) || // 172.16.0.0/12
    n >>> 16 === ((192 << 8) | 168)
  )
}

export function normalizeIp(ip: string): string {
  return ip.startsWith('::ffff:') ? ip.slice(7) : ip
}

/** IP 是否在允許清單（支援 a.b.c.d 或 a.b.c.d/nn；IPv6 只做完全相等） */
export function ipAllowed(ip: string, allow: string[]): boolean {
  if (allow.length === 0) return true
  const n = ipv4ToInt(ip)
  for (const rule of allow) {
    if (rule === ip) return true
    const [base, bits] = rule.split('/')
    if (n === null || !base || bits === undefined) continue
    const b = ipv4ToInt(base)
    const len = Number(bits)
    if (b === null || !Number.isInteger(len) || len < 0 || len > 32) continue
    const mask = len === 0 ? 0 : (~0 << (32 - len)) >>> 0
    if ((n & mask) >>> 0 === (b & mask) >>> 0) return true
  }
  return false
}
function ipv4ToInt(ip: string): number | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip)
  if (!m) return null
  const parts = m.slice(1).map(Number)
  if (parts.some((p) => p > 255)) return null
  return ((parts[0]! << 24) | (parts[1]! << 16) | (parts[2]! << 8) | parts[3]!) >>> 0
}

/**
 * 滑動視窗速率限制（單機記憶體版；多副本時改用 Redis）。
 * 回傳 null＝放行；否則回傳建議等待秒數。
 */
export class RateLimiter {
  private hits = new Map<string, number[]>()
  private lastSweep = Date.now()
  constructor(private windowMs = 60_000) {}
  check(key: string, limit: number): number | null {
    const now = Date.now()
    this.sweep(now)
    const arr = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs)
    if (arr.length >= limit) {
      this.hits.set(key, arr)
      return Math.ceil((this.windowMs - (now - (arr[0] ?? now))) / 1000)
    }
    arr.push(now)
    this.hits.set(key, arr)
    return null
  }
  private sweep(now: number) {
    if (now - this.lastSweep < 30_000) return
    this.lastSweep = now
    for (const [k, v] of this.hits) {
      const kept = v.filter((t) => now - t < this.windowMs)
      if (kept.length === 0) this.hits.delete(k)
      else this.hits.set(k, kept)
    }
  }
  reset() {
    this.hits.clear()
  }
}

/**
 * 同一把鎖的工作排隊執行（單機版；多副本時改用資料庫鎖）。
 * 用在「先查再寫」的地方，避免兩個同時進來的請求都查到「還沒有」。
 */
export class KeyedLock {
  private tails = new Map<string, Promise<unknown>>()
  async run<T>(key: string, work: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve()
    const current = previous.then(work, work)
    const tail = current.catch(() => {})
    this.tails.set(key, tail)
    try {
      return await current
    } finally {
      if (this.tails.get(key) === tail) this.tails.delete(key)
    }
  }
}

/** 驗證失敗鎖定：同一 IP 短時間內猜金鑰太多次就先擋掉 */
export class FailureLock {
  private fails = new Map<string, { n: number; until: number }>()
  constructor(
    private max = 20,
    private windowMs = 10 * 60_000,
    private lockMs = 15 * 60_000,
  ) {}
  locked(ip: string): number | null {
    const f = this.fails.get(ip)
    if (!f) return null
    if (f.until > Date.now() && f.n >= this.max) return Math.ceil((f.until - Date.now()) / 1000)
    if (f.until <= Date.now()) this.fails.delete(ip)
    return null
  }
  fail(ip: string) {
    const now = Date.now()
    const f = this.fails.get(ip)
    if (!f || f.until <= now) {
      this.fails.set(ip, { n: 1, until: now + this.windowMs })
      return
    }
    f.n += 1
    if (f.n >= this.max) f.until = now + this.lockMs
  }
  reset() {
    this.fails.clear()
  }
}

/** 台灣統一編號檢核（財政部 2023 年起新規：加權和可被 5 整除） */
export function isValidTaxId(id: string): boolean {
  if (!/^\d{8}$/.test(id)) return false
  const w = [1, 2, 1, 2, 1, 2, 4, 1]
  let sum = 0
  for (let i = 0; i < 8; i++) {
    const p = Number(id[i]) * w[i]!
    sum += Math.floor(p / 10) + (p % 10)
  }
  if (sum % 5 === 0) return true
  // 第 7 位是 7 時，7×4=28 的十位個位可視為 1 或 0，任一成立即可
  return id[6] === '7' && (sum + 1) % 5 === 0
}

/** 拒絕含控制字元的文字（會壞 XML／log 注入）。用碼位判斷，不在原始碼放控制字元。 */
export function hasControlChars(s: string): boolean {
  for (const ch of s) {
    const c = ch.codePointAt(0) ?? 0
    if (c < 0x20 || (c >= 0x7f && c <= 0x9f)) return true
  }
  return false
}

export function sha256Hex(s: string): string {
  return createHash('sha256').update(s).digest('hex')
}
