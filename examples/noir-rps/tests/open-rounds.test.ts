import { describe, expect, it } from 'vitest'
import { createHouse, type HouseChain } from '../server/house'
import { stakeMemo } from '../src/rules'

const MAX = 10_000
const TTL = 10 * 60_000
const HOUSE = 'GHOUSE'

function setup() {
  const clock = { t: 1_000_000 }
  let roundId = ''
  const chain: HouseChain = {
    address: HOUSE,
    getPayment: async () => ({
      successful: true, memo: stakeMemo(roundId, 'rock'),
      operations: [{ type: 'payment', assetType: 'native', from: 'GPLAYER', to: HOUSE, amount: '2.0000000' }],
    }),
    pay: async () => 'b'.repeat(64),
  }
  const house = createHouse(chain, () => clock.t)
  const play = (id: string) => { roundId = id; return house.play({ roundId: id, txHash: 'a'.repeat(64) }) }
  const open = async (n: number) => { const ids: string[] = []; for (let i = 0; i < n; i++) ids.push((await house.newRound()).roundId); return ids }
  return { clock, house, play, open }
}

describe('open rounds', () => {
  it('deals up to 10,000 open rounds, then waits for one to finish', async () => {
    const { house, play, open } = setup()
    const ids = await open(MAX)
    await expect(house.newRound()).rejects.toMatchObject({ status: 503 })
    // The oldest and the newest open round can both still be played.
    await expect(play(ids[0])).resolves.toMatchObject({ roundId: ids[0], playerMove: 'rock' })
    await expect(play(ids[MAX - 1])).resolves.toMatchObject({ roundId: ids[MAX - 1] })
    // Two rounds finished, so two more fit.
    await open(2)
    await expect(house.newRound()).rejects.toMatchObject({ status: 503 })
  }, 60_000)

  it('keeps the limit when rounds are requested at the same time', async () => {
    const { house, open } = setup()
    await open(MAX - 1)
    const results = await Promise.allSettled(Array.from({ length: 5 }, () => house.newRound()))
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
  }, 60_000)

  it('deals again once the open rounds have expired', async () => {
    const { clock, house, open } = setup()
    await open(MAX)
    clock.t += TTL + 1
    await expect(house.newRound()).resolves.toMatchObject({ house: HOUSE })
  }, 60_000)
})
