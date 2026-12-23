import { AssetCode } from '@/types'
import { TokenIcon } from '@/components/TokenIcon'

interface CurrencyTokenProps {
  asset: AssetCode
  size?: number
}

/**
 * An asset's coin mark. Delegates to `TokenIcon`, which shows the issuer's
 * official logo (XLM: Stellar's own mark) — never a self-made glyph.
 */
export function CurrencyToken({ asset, size = 38 }: CurrencyTokenProps) {
  return <TokenIcon asset={asset === 'XLM' ? 'native' : { code: asset }} size={size} />
}
