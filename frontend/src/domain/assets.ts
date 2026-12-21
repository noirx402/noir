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
}

/**
 * Tokens offered in "Add token". Issuers and home domains checked against
 * Horizon on 2026-12-21 (testnet USDC's issuer still reports centre.io). Anything else can still be added by code
 * and issuer; the app then shows the issuer's on-chain home domain so the
 * user can judge it.
 */
export const KNOWN_ASSETS: Record<'testnet' | 'mainnet', KnownAsset[]> = {
  testnet: [
    { code: 'USDC', issuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5', name: 'USD Coin (testnet)', domain: 'centre.io', faucet: 'https://faucet.circle.com' },
    { code: 'EURC', issuer: 'GB3Q6QDZYTHWT7E5PVS3W7FUT5GVAFC5KSZFFLPU25GO7VTC3NM2ZTVO', name: 'Euro Coin (testnet)', domain: 'circle.com', faucet: 'https://faucet.circle.com' },
  ],
  mainnet: [
    { code: 'USDC', issuer: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN', name: 'USD Coin', domain: 'circle.com' },
    { code: 'EURC', issuer: 'GDHU6WRG4IEQXM5NZ4BMPKOXHW76MZM4Y2IEMFDVXBSDP6SJY4ITNPP2', name: 'Euro Coin', domain: 'circle.com' },
  ],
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
