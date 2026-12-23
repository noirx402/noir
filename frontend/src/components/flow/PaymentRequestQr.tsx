import { useRef } from 'react'
import { View, Text, StyleSheet, Share } from 'react-native'
import QRCode from 'react-native-qrcode-svg'
import { Colors, Spacing, Fonts, Type, FontScaleCap } from '@/constants/theme'
import { buildPaymentRequestUri } from '@/lib/paymentQr'
import { stellarService } from '@/services/stellar-service'
import { toStellarAmount } from '@/lib/stellarAccount'
import { formatFullAmount } from '@/components/ui/format'
import { useHorizonPayments } from '@/hooks/useHorizonPayments'
import { VerifyingPulse } from '@/components/brand/VerifyingPulse'
import { Button } from '@/components/Button'

export interface IncomingPayment {
  hash: string
  from: string
  amount: number
}

/** What is asked for. XLM, or a token by code and issuer. */
export interface RequestAsset { code: string; issuer?: string }

interface PaymentRequestQrProps {
  address: string
  /** Requested amount; 0/undefined = payer chooses. */
  amount?: number
  asset: RequestAsset
  /** Fired once, for the first incoming payment in that asset that covers the request. */
  onPaid?: (p: IncomingPayment) => void
}

/**
 * A SEP-0007 payment-request QR (any Stellar wallet can scan it) that watches
 * the account live and reports the payment when it lands.
 */
export function PaymentRequestQr({ address, amount, asset, onPaid }: PaymentRequestQrProps) {
  const uri = buildPaymentRequestUri({ destination: address, amount: amount ? toStellarAmount(amount) : undefined, asset: asset.issuer ? { code: asset.code, issuer: asset.issuer } : undefined, networkPassphrase: stellarService.passphrase })
  const fired = useRef(false)

  const status = useHorizonPayments(address, (r) => {
    if (fired.current || !onPaid) return
    const incoming =
      (r?.type === 'payment' && r.to === address && (asset.issuer ? r.asset_code === asset.code && r.asset_issuer === asset.issuer : r.asset_type === 'native'))
        ? { amount: parseFloat(r.amount), from: r.from }
        : (!asset.issuer && r?.type === 'create_account' && r.account === address)
          ? { amount: parseFloat(r.starting_balance), from: r.funder }
          : null
    if (!incoming) return
    // Small tolerance for float formatting; a short payment doesn't settle the request.
    if (amount && incoming.amount + 1e-7 < amount) return
    fired.current = true
    onPaid({ hash: r.transaction_hash, from: incoming.from, amount: incoming.amount })
  })

  const share = () => {
    Share.share({ message: amount ? `Pay me ${formatFullAmount(toStellarAmount(amount))} ${asset.code} on Stellar: ${uri}` : `My Stellar address: ${address}` }).catch(() => {})
  }

  return (
    <View style={styles.wrap}>
      {amount ? (
        <Text style={styles.amount} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.6} maxFontSizeMultiplier={FontScaleCap.display}>{formatFullAmount(toStellarAmount(amount))} <Text style={styles.asset}>{asset.code}</Text></Text>
      ) : null}
      <View style={styles.qrCard}>
        <QRCode value={uri} size={208} backgroundColor={Colors.white} color={Colors.black} />
      </View>
      <View style={styles.statusRow} accessibilityLiveRegion="polite">
        {status === 'live' ? <VerifyingPulse size={16} /> : null}
        <Text style={styles.status}>
          {status === 'live' ? 'Waiting for payment…' : status === 'connecting' ? 'Connecting to Stellar…' : 'Offline — the payment will still arrive'}
        </Text>
      </View>
      <Text style={styles.hint}>Any Stellar wallet can scan this. You’ll see it here the moment it’s paid.</Text>
      <View style={styles.share}><Button label="Share request" icon="share-outline" onPress={share} fullWidth /></View>
    </View>
  )
}

const styles = StyleSheet.create({
  share: { alignSelf: 'stretch', marginTop: 8 },
  wrap: { alignItems: 'center', gap: Spacing.md },
  qrCard: { padding: Spacing.md, backgroundColor: Colors.white, borderRadius: 20 },
  amount: { ...Type.display, fontSize: 34, lineHeight: 42 },
  asset: { ...Type.title3, fontFamily: Fonts.displayRg, color: Colors.labelSecondary },
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  status: { ...Type.subhead, flexShrink: 1, textAlign: 'center' },
  hint: { ...Type.footnote, textAlign: 'center' },
})
