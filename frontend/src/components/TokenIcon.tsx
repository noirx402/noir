import { Image, View, Text, StyleSheet, type ImageSourcePropType } from 'react-native'
import { StellarMark } from '@/components/brand/BrandGlyph'

/**
 * Each token's own logo, as its issuer publishes it in the `image` field of
 * its stellar.toml (downloaded 2026-12-22, resized to 128 px):
 *  - USDC   https://www.centre.io/images/usdc/usdc-icon-86074d9d49.png
 *  - USDT0  https://docs.tenet.network/downloads/usdt0/Symbol_USDT0_Secondary.png
 *  - PYUSD  https://424565.fs1.hubspotusercontent-na1.net/hubfs/424565/PYUSDLOGO.png
 *  - USDGLO https://app.glodollar.org/glo-logo.png
 * XLM uses Stellar's official mark (BrandGlyph), white on black as in
 * Stellar's brand assets. Logos are keyed by code AND issuer, so a lookalike
 * token with the same code never borrows a real logo.
 */
const LOGOS: Record<string, ImageSourcePropType> = {
  // USDC: mainnet (Circle) and testnet (Circle's testnet issuer)
  'USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN': require('../../assets/tokens/usdc.png'),
  'USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5': require('../../assets/tokens/usdc.png'),
  'USDT0:GATISXX6BZ6NC7IKQBY37CJD4SOZL3CYZJWXEDG6JVIY4WBS6KXJHN6Q': require('../../assets/tokens/usdt0.png'),
  'PYUSD:GDQE7IXJ4HUHV6RQHIUPRJSEZE4DRS5WY577O2FY6YQ5LVWZ7JZTU2V5': require('../../assets/tokens/pyusd.png'),
  'USDGLO:GBBS25EGYQPGEZCGCFBKG4OAGFXU6DSOQBGTHELLJT3HZXZJ34HWS6XV': require('../../assets/tokens/usdglo.png'),
}

export type TokenIconAsset = 'native' | 'XLM' | { code: string; issuer?: string }

/** The logo for a token, or null when its issuer publishes none we ship. */
export function tokenLogo(asset: TokenIconAsset): ImageSourcePropType | null {
  if (asset === 'native' || asset === 'XLM') return null
  return asset.issuer ? LOGOS[`${asset.code}:${asset.issuer}`] ?? null : null
}

export function TokenIcon({ asset, size = 40 }: { asset: TokenIconAsset; size?: number }) {
  const round = { width: size, height: size, borderRadius: size / 2 }
  if (asset === 'native' || asset === 'XLM') {
    return (
      <View style={[styles.xlm, round]} accessibilityLabel="XLM">
        <StellarMark size={size * 0.56} color="#FFFFFF" />
      </View>
    )
  }
  const logo = tokenLogo(asset)
  if (logo) return <Image source={logo} style={round} accessibilityLabel={asset.code} />
  // No published logo (unverified or custom token): its code, plainly.
  return (
    <View style={[styles.badge, round]} accessibilityLabel={asset.code}>
      <Text style={[styles.badgeText, { fontSize: size * 0.3 }]} numberOfLines={1} adjustsFontSizeToFit>
        {asset.code.slice(0, 4)}
      </Text>
    </View>
  )
}

const styles = StyleSheet.create({
  xlm: { backgroundColor: '#000000', alignItems: 'center', justifyContent: 'center', borderWidth: StyleSheet.hairlineWidth, borderColor: 'rgba(255,255,255,0.28)' },
  badge: { backgroundColor: '#2C2C2E', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4 },
  badgeText: { color: 'rgba(255,255,255,0.75)', fontWeight: '600' },
})
