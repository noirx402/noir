import { isIP } from 'node:net'

/** Eight 16-bit groups, as lowercase hex without leading zeros. */
export function expandIpv6(ip: string): string[] {
  let s = ip
  // A trailing dotted IPv4 part is two groups.
  const v4 = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(s)
  if (v4) {
    const [a, b, c, d] = v4.slice(1).map(Number)
    s = s.slice(0, v4.index) + `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`
  }
  const [head, tail] = s.split('::')
  const h = head ? head.split(':') : []
  const t = tail !== undefined && tail ? tail.split(':') : []
  const fill = s.includes('::') ? Array(8 - h.length - t.length).fill('0') : []
  return [...h, ...fill, ...t].map((g) => parseInt(g || '0', 16).toString(16))
}

/**
 * True for any address a webhook must not reach: loopback, private, CGNAT,
 * link-local (incl. cloud metadata at 169.254.169.254 / fd00:ec2::254),
 * benchmarking, documentation, IETF-reserved, multicast and broadcast, and
 * IPv6 forms that embed or translate to IPv4 (mapped, compatible, NAT64,
 * 6to4, Teredo). Anything that isn't a valid IP counts as private.
 */
export function isPrivateIp(raw: string): boolean {
  const ip = raw.trim().replace(/^\[|\]$/g, '').replace(/%.*$/, '').toLowerCase()
  const kind = isIP(ip)
  if (kind === 4) return isPrivateIpv4(ip)
  if (kind !== 6) return true
  const g = expandIpv6(ip).map((x) => parseInt(x, 16))
  const zeroPrefix = (n: number) => g.slice(0, n).every((x) => x === 0)
  // ::ffff:a.b.c.d (mapped) and ::a.b.c.d (compatible, incl. :: and ::1): judge the IPv4 part, and
  // refuse the compatible form outright.
  if (zeroPrefix(5) && g[5] === 0xffff) return isPrivateIpv4(`${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`)
  if (zeroPrefix(6)) return true
  if (g[0] === 0x64 && g[1] === 0xff9b) return true // NAT64 64:ff9b::/96 and 64:ff9b:1::/48
  if (g[0] === 0x100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true // discard 100::/64
  if (g[0] === 0x2001 && g[1] < 0x200) return true // IETF protocol assignments 2001::/23 (incl. Teredo 2001::/32)
  if (g[0] === 0x2001 && g[1] === 0xdb8) return true // documentation
  if (g[0] === 0x2002) return true // 6to4 embeds an IPv4 address
  if ((g[0] & 0xfe00) === 0xfc00) return true // unique local fc00::/7 (incl. fd00:ec2::254)
  if ((g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xffc0) === 0xfec0) return true // link-local, site-local
  if ((g[0] & 0xff00) === 0xff00) return true // multicast
  return false
}

function isPrivateIpv4(ip: string): boolean {
  const [a, b, c] = ip.split('.').map(Number)
  return a === 0 || a === 10 || a === 127 || a >= 224 || // this-net, private, loopback, multicast + reserved + broadcast
    (a === 100 && b >= 64 && b <= 127) || // CGNAT
    (a === 169 && b === 254) || // link-local, cloud metadata
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) || // IETF protocol assignments, TEST-NET-1
    (a === 192 && b === 88 && c === 99) || // 6to4 relay
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) || // benchmarking 198.18.0.0/15
    (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113) // TEST-NET-2/3
}
