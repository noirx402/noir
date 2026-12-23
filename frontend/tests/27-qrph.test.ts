import { describe, it, expect } from 'vitest'
import { parseQrPh, parseTlv, crc16 } from '@/lib/qrph'
import { parsePaymentQr } from '@/lib/paymentQr'

const tlv = (id: string, v: string) => id + String(v.length).padStart(2, '0') + v
function qr(fields: string) { const body = fields + '6304'; return body + crc16(body) }
const merchant = tlv('27', tlv('00', 'com.p2pqrpay') + tlv('01', 'GXCHPHM2XXX') + tlv('03', '09171234567'))
const STATIC = qr(tlv('00', '01') + tlv('01', '11') + merchant + tlv('52', '5814') + tlv('53', '608') + tlv('58', 'PH') + tlv('59', 'NOIR TEST CAFE') + tlv('60', 'MANILA'))
const DYNAMIC = qr(tlv('00', '01') + tlv('01', '12') + merchant + tlv('53', '608') + tlv('54', '150.50') + tlv('58', 'PH') + tlv('59', 'SARI-SARI') + tlv('60', 'CEBU'))

describe('QR Ph', () => {
  it('reads a static merchant code', () => {
    const q = parseQrPh(STATIC)!
    expect(q).toMatchObject({ kind: 'static', merchantName: 'NOIR TEST CAFE', city: 'MANILA', scheme: 'com.p2pqrpay', acquirer: 'GXCHPHM2XXX', mcc: '5814' })
    expect(q.amount).toBeUndefined()
    expect(q.raw).toBe(STATIC)
  })
  it('reads a dynamic code with its amount', () => {
    expect(parseQrPh(DYNAMIC)).toMatchObject({ kind: 'dynamic', merchantName: 'SARI-SARI', amount: '150.50' })
  })
  it('accepts whitespace around the code and a lowercase checksum', () => {
    expect(parseQrPh(`  ${STATIC}\n`)).not.toBeNull()
    expect(parseQrPh(STATIC.slice(0, -4) + STATIC.slice(-4).toLowerCase())).not.toBeNull()
  })
  it('refuses damaged codes', () => {
    expect(parseQrPh(STATIC.replace('NOIR', 'N0IR'))).toBeNull()          // checksum no longer matches
    expect(parseQrPh(STATIC.slice(0, -1))).toBeNull()                       // truncated
    expect(parseQrPh('000201' + 'garbage')).toBeNull()
  })
  it('refuses codes for other countries or currencies', () => {
    const sg = qr(tlv('00', '01') + tlv('01', '11') + merchant + tlv('53', '702') + tlv('58', 'SG') + tlv('59', 'SHOP'))
    expect(parseQrPh(sg)).toBeNull()
  })
  it('leaves Stellar QR codes to the Stellar parser, and vice versa', () => {
    const g = 'GDRXE2BQUC3AZNPVFSCEZ76NJ3WWL25FYFK6RGZGIEKWE4SOOHSUJUJ6'
    expect(parseQrPh(g)).toBeNull()
    expect(parseQrPh(`web+stellar:pay?destination=${g}`)).toBeNull()
    expect(parsePaymentQr(STATIC)).toBeNull()
  })
  it('parses EMVCo fields and rejects bad lengths', () => {
    expect(parseTlv('0002010102')).toBeNull()
    expect(parseTlv(tlv('59', 'ABC'))?.get('59')).toBe('ABC')
  })
})
