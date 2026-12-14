import { z } from 'zod'

/** 全部從環境變數來；缺了就啟動失敗（fail-fast），不寫死任何預設密鑰。 */
const schema = z.object({
  DATABASE_URL: z.string().min(1),
  PORT: z.coerce.number().default(3010),
  SELLER_TAX_ID: z.string().regex(/^\d{8}$/),
  SELLER_NAME: z.string().min(1),
  SELLER_ADDRESS: z.string().optional(),
  SELLER_PERSON_IN_CHARGE: z.string().optional(),
  SELLER_EMAIL: z.string().optional(),
  /** Turnkey 的工作目錄。底下的子目錄是 Turnkey 規定的，見 @fapio/turnkey 的 folders.ts */
  TURNKEY_WORK_DIR: z.string().min(1).default('/turnkey-work'),
  /** Turnkey 自己的資料庫，用來看每一張送出去的結果。沒設就用同一個 PostgreSQL 裡的 turnkey */
  TURNKEY_DATABASE_URL: z
    .string()
    .optional()
    .transform((v) => v || undefined),
  /** 財政部 QRCode 加密金鑰（32 個十六進位字元 = AES-128）。沒設就不簽 QR，發票照樣能開。 */
  QR_AES_KEY: z
    .string()
    .regex(/^[0-9a-fA-F]{32}$/, 'QR_AES_KEY 必須是 32 個十六進位字元')
    .optional()
    .or(z.literal('').transform(() => undefined)),
  /** 管理端點（建金鑰）用的密鑰，至少 32 字元 */
  ADMIN_TOKEN: z.string().min(32),
  /** 預設 false：管理端點只接受從機器本機（SSH 進去 curl 127.0.0.1）打的請求，經 Cloudflare 進來的一律 404 */
  ADMIN_ALLOW_REMOTE: z
    .string()
    .default('false')
    .transform((v) => v === 'true'),
  /**
   * 前面是不是 Cloudflare（教學的標準架法）。用 nginx、Caddy 等其他代理時要設 false，
   * 否則任何人都能自己填 cf-connecting-ip 假裝成別的 IP。
   */
  TRUST_CLOUDFLARE: z
    .string()
    .default('true')
    .transform((v) => v === 'true'),
  /** 每個來源 IP 每分鐘上限（金鑰另有自己的上限） */
  RATE_LIMIT_IP_PER_MINUTE: z.coerce.number().int().min(1).default(300),
  /** 請求 body 上限（bytes） */
  MAX_BODY_BYTES: z.coerce
    .number()
    .int()
    .min(1024)
    .default(256 * 1024),
})
export type Config = z.infer<typeof schema>

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const r = schema.safeParse(env)
  if (!r.success) {
    const missing = r.error.issues.map((i) => i.path.join('.')).join(', ')
    throw new Error(`環境變數不完整或格式錯誤：${missing}`)
  }
  return r.data
}

export function turnkeyDatabaseUrl(cfg: Config): string {
  if (cfg.TURNKEY_DATABASE_URL) return cfg.TURNKEY_DATABASE_URL
  const u = new URL(cfg.DATABASE_URL)
  u.pathname = '/turnkey'
  u.search = ''
  return u.toString()
}
