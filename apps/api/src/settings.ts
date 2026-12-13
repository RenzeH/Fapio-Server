import type { PrismaClient } from '@fapio/db'
import type { Config } from './config.js'

/**
 * 有效設定 = 資料庫（App 改的）蓋過環境變數（開機時給的）。
 *
 * 為什麼要有這一層：賣方名稱、負責人、QRCode 金鑰這些東西會變，
 * 但改 .env 得 SSH 進機器再重開容器。放資料庫就能從 App 改，改完立刻生效。
 * 環境變數留著當「還沒設定過」的底：全新機器不填資料庫也能開票。
 *
 * 快取 10 秒，避免每張發票都多查一次資料庫；改設定時會立刻清掉。
 */
export interface EffectiveSettings {
  sellerName: string
  sellerTaxId: string
  sellerAddress?: string
  sellerPersonInCharge?: string
  sellerEmail?: string
  qrAesKey?: string
  /** 這些欄位是不是已經被 App 改過（給設定頁顯示用） */
  overridden: string[]
  updatedAt: Date | null
}

let cache: { at: number; value: EffectiveSettings } | null = null
const TTL_MS = 10_000

export function clearSettingsCache() {
  cache = null
}

export async function getSettings(prisma: PrismaClient, cfg: Config): Promise<EffectiveSettings> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.value
  const row = await prisma.serverSetting
    .findUnique({ where: { id: 'singleton' } })
    .catch(() => null)
  const overridden: string[] = []
  const pick = (name: string, dbValue: string | null | undefined, envValue?: string) => {
    if (dbValue) {
      overridden.push(name)
      return dbValue
    }
    return envValue
  }
  const value: EffectiveSettings = {
    sellerName: pick('sellerName', row?.sellerName, cfg.SELLER_NAME) ?? cfg.SELLER_NAME,
    sellerTaxId: pick('sellerTaxId', row?.sellerTaxId, cfg.SELLER_TAX_ID) ?? cfg.SELLER_TAX_ID,
    ...(pick('sellerAddress', row?.sellerAddress, cfg.SELLER_ADDRESS)
      ? { sellerAddress: (row?.sellerAddress || cfg.SELLER_ADDRESS) as string }
      : {}),
    ...(pick('sellerPersonInCharge', row?.sellerPersonInCharge, cfg.SELLER_PERSON_IN_CHARGE)
      ? {
          sellerPersonInCharge: (row?.sellerPersonInCharge ||
            cfg.SELLER_PERSON_IN_CHARGE) as string,
        }
      : {}),
    ...(pick('sellerEmail', row?.sellerEmail, cfg.SELLER_EMAIL)
      ? { sellerEmail: (row?.sellerEmail || cfg.SELLER_EMAIL) as string }
      : {}),
    ...(pick('qrAesKey', row?.qrAesKey, cfg.QR_AES_KEY)
      ? { qrAesKey: (row?.qrAesKey || cfg.QR_AES_KEY) as string }
      : {}),
    overridden,
    updatedAt: row?.updatedAt ?? null,
  }
  cache = { at: Date.now(), value }
  return value
}
