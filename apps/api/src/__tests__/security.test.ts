import { describe, expect, it } from 'vitest'
import {
  FailureLock,
  hasControlChars,
  ipAllowed,
  isInternalIp,
  isValidTaxId,
  RateLimiter,
  safeEqual,
} from '../security.js'

describe('security helpers', () => {
  it('統編檢核：示範 12345675、範例 87654322 合法；改一碼就不合法', () => {
    expect(isValidTaxId('12345675')).toBe(true)
    expect(isValidTaxId('87654322')).toBe(true)
    expect(isValidTaxId('12345678')).toBe(false)
    expect(isValidTaxId('82879695')).toBe(false)
  })
  it('IP 允許清單：單一 IP 與 CIDR', () => {
    expect(ipAllowed('1.2.3.4', [])).toBe(true)
    expect(ipAllowed('1.2.3.4', ['1.2.3.4'])).toBe(true)
    expect(ipAllowed('1.2.3.9', ['1.2.3.0/24'])).toBe(true)
    expect(ipAllowed('1.2.4.9', ['1.2.3.0/24'])).toBe(false)
    expect(ipAllowed('unknown', ['1.2.3.0/24'])).toBe(false)
  })
  it('速率限制與失敗鎖定', () => {
    const rl = new RateLimiter(60_000)
    for (let i = 0; i < 3; i++) expect(rl.check('k', 3)).toBeNull()
    expect(rl.check('k', 3)).toBeGreaterThan(0)
    const fl = new FailureLock(3, 60_000, 60_000)
    fl.fail('ip')
    fl.fail('ip')
    expect(fl.locked('ip')).toBeNull()
    fl.fail('ip')
    expect(fl.locked('ip')).toBeGreaterThan(0)
  })
  it('內部網段判斷（Docker 橋接也算本機）', () => {
    for (const ip of [
      '127.0.0.1',
      '10.1.2.3',
      '172.18.0.1',
      '172.31.255.255',
      '192.168.1.9',
      '::1',
    ])
      expect(isInternalIp(ip)).toBe(true)
    for (const ip of ['172.32.0.1', '11.0.0.1', '1.2.3.4', '8.8.8.8', 'unknown'])
      expect(isInternalIp(ip)).toBe(false)
  })
  it('控制字元與常數時間比較', () => {
    expect(hasControlChars('美式咖啡')).toBe(false)
    expect(hasControlChars(`a${String.fromCharCode(0)}b`)).toBe(true)
    expect(hasControlChars(`a${String.fromCharCode(27)}[31m`)).toBe(true)
    expect(safeEqual('abc', 'abc')).toBe(true)
    expect(safeEqual('abc', 'abd')).toBe(false)
    expect(safeEqual('abc', 'abcd')).toBe(false)
  })
})
