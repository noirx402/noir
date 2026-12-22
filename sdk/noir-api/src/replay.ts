/**
 * Signatures already accepted, so a captured signed request can't be sent
 * again inside its timestamp window. Entries live `ttlMs` (longer than the
 * auth window, so nothing that would still verify is forgotten). Insertion
 * order is time order, so expiry pops from the front.
 *
 * Bounded: when full of live entries it refuses (`'full'`) rather than forget
 * one that could still be replayed.
 */
export class ReplayCache {
  private seen = new Map<string, number>()

  constructor(
    private readonly ttlMs = 120_000,
    private readonly max = 200_000,
    private readonly now: () => number = Date.now,
  ) {}

  get size() { return this.seen.size }

  /** Records `key`. 'replay' if it was already there; 'full' if there's no room. */
  claim(key: string): 'ok' | 'replay' | 'full' {
    const t = this.now()
    for (const [k, at] of this.seen) {
      if (t - at < this.ttlMs) break
      this.seen.delete(k)
    }
    if (this.seen.has(key)) return 'replay'
    if (this.seen.size >= this.max) return 'full'
    this.seen.set(key, t)
    return 'ok'
  }

  /** Forgets `key` (the request it authorized failed for a reason the caller may retry). */
  release(key: string) { this.seen.delete(key) }
}
