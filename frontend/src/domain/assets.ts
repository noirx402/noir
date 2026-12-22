/**
 * Tokens other than XLM: classic Stellar assets held through a trustline.
 * Pure helpers (no network), so they can be unit-tested.
 */
import { StrKey } from '@stellar/stellar-sdk/axios'

export interface AssetRef { code: string; issuer: string }

export interface KnownAsset extends AssetRef {
  name: string
  /** Where the issuer publishes its stellar.toml; checked against the issuer's home_domain on-chain. */
  domain: string
  /** Where to get some on Testnet, if anywhere. */
  faucet?: string
  /** A fiat-backed US-dollar stablecoin: cards can hold it, with dollar limits. */
  usd?: boolean
}

/**
 * Tokens offered in "Add token". Issuers and home domains checked against
 * Horizon on 2026-12-21 (testnet USDC's issuer still reports centre.io).
 * Mainnet USD stablecoins (USDT0, PYUSD, USDGLO) were matched against each
 * issuer's own stellar.toml on 2026-12-22; none publishes a testnet issuer,
 * so on Testnet only Circle's USDC is a verified dollar. Anything else can still be added by code
 * and issuer; the app then shows the issuer's on-chain home domain so the
 * user can judge it.
 */
export const KNOWN_ASSETS: Record<'testnet' | 'mainnet', KnownAsset[]> = {
  testnet: [
    { code: 'USDC', issuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5', name: 'USD Coin (testnet)', domain: 'centre.io', faucet: 'https://faucet.circle.com', usd: true },
    { code: 'EURC', issuer: 'GB3Q6QDZYTHWT7E5PVS3W7FUT5GVAFC5KSZFFLPU25GO7VTC3NM2ZTVO', name: 'Euro Coin (testnet)', domain: 'circle.com', faucet: 'https://faucet.circle.com' },
  ],
  mainnet: [
    { code: 'USDC', issuer: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN', name: 'USD Coin', domain: 'circle.com', usd: true },
    { code: 'EURC', issuer: 'GDHU6WRG4IEQXM5NZ4BMPKOXHW76MZM4Y2IEMFDVXBSDP6SJY4ITNPP2', name: 'Euro Coin', domain: 'circle.com' },
    // Tether's USDT on Stellar is USDT0 (LayerZero OFT, live since Sep 2026). Its issuer is locked and
    // sets no home_domain, so the toml domain is pinned here. Any asset coded plain "USDT" is NOT Tether.
    { code: 'USDT0', issuer: 'GATISXX6BZ6NC7IKQBY37CJD4SOZL3CYZJWXEDG6JVIY4WBS6KXJHN6Q', name: 'USDT0 (Tether)', domain: 'tenet.network', usd: true },
    { code: 'PYUSD', issuer: 'GDQE7IXJ4HUHV6RQHIUPRJSEZE4DRS5WY577O2FY6YQ5LVWZ7JZTU2V5', name: 'PayPal USD', domain: 'token-metadata.paxos.com', usd: true },
    { code: 'USDGLO', issuer: 'GBBS25EGYQPGEZCGCFBKG4OAGFXU6DSOQBGTHELLJT3HZXZJ34HWS6XV', name: 'Glo Dollar', domain: 'app.glodollar.org', usd: true },
  ],
}

/** The verified US-dollar stablecoins on a network, USDC first. */
export function usdStablecoins(network: 'testnet' | 'mainnet'): KnownAsset[] {
  return KNOWN_ASSETS[network].filter((a) => a.usd)
}

/** Is `a` one of the verified US-dollar stablecoins (code AND issuer)? */
export function isUsdStablecoin(network: 'testnet' | 'mainnet', a: AssetRef | 'native'): boolean {
  return a !== 'native' && usdStablecoins(network).some((s) => s.code === a.code && s.issuer === a.issuer)
}

/** Stellar asset codes: 1–12 letters/digits. */
export function validateAsset(code: string, issuer: string): AssetRef {
  const c = code.trim().toUpperCase()
  const i = issuer.trim().toUpperCase()
  if (!/^[A-Z0-9]{1,12}$/.test(c)) throw new Error('A token code is 1 to 12 letters or digits.')
  if (c === 'XLM') throw new Error('XLM is the network’s own token; it needs no adding.')
  if (!StrKey.isValidEd25519PublicKey(i)) throw new Error('The issuer is a Stellar address starting with G (56 characters).')
  return { code: c, issuer: i }
}

/** Stable id for routes and keys: "USDC:G…" ("native" for XLM). */
export function assetId(a: AssetRef | 'native'): string {
  return a === 'native' ? 'native' : `${a.code}:${a.issuer}`
}

export function parseAssetId(id: string): AssetRef | 'native' {
  if (id === 'native' || id === 'XLM') return 'native'
  const [code, issuer] = id.split(':')
  return validateAsset(code ?? '', issuer ?? '')
}

export function knownAsset(network: 'testnet' | 'mainnet', a: AssetRef): KnownAsset | undefined {
  return KNOWN_ASSETS[network].find((k) => k.code === a.code && k.issuer === a.issuer)
}

/**
 * A trustline can only be removed with a zero balance and nothing locked in
 * offers; otherwise the network refuses (op_invalid_limit).
 */
export function canRemoveTrustline(t: { balance: string; buyingLiabilities?: string; sellingLiabilities?: string }): boolean {
  const zero = (v?: string) => !v || Number(v) === 0
  return zero(t.balance) && zero(t.buyingLiabilities) && zero(t.sellingLiabilities)
}

/** Short label for an issuer: its home domain if it has one, else G…XXXX. */
export function issuerLabel(issuer: string, homeDomain?: string | null): string {
  return homeDomain || `${issuer.slice(0, 4)}…${issuer.slice(-4)}`
}
