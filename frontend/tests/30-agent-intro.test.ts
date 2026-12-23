import { describe, it, expect, vi } from 'vitest'

vi.mock('@expo/vector-icons', () => ({ Ionicons: { glyphMap: {} } }))

describe('card agent explainer', () => {
  it('covers what the agent is, the limits, and what the owner controls', async () => {
    const { AGENT_INTRO_PAGES } = await import('@/components/flow/AgentIntro')
    expect(AGENT_INTRO_PAGES.map((p) => p.title)).toEqual([
      'Each card gets its own agent',
      'Limits you choose, enforced on Stellar',
      'You stay in control',
    ])
    const text = JSON.stringify(AGENT_INTRO_PAGES)
    // Non-custodial, the defaults, and the owner's controls are all stated.
    expect(text).toMatch(/never holds your keys/)
    expect(text).toMatch(/100 USDC a payment and 500 a day/)
    expect(text).toMatch(/XLM: 250 and 1,000/)
    expect(text).toMatch(/Change the limits anytime.*token while its tap balance is empty/)
    expect(text).toMatch(/revoke the card/)
  })
})
