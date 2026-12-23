import { AUTO_LOCK_CHOICES } from '../shared/protocol'
import { busy, h, send } from '../shared/ui'
import type { ReaderFormat } from '../shared/noir'
import { back, btn, chips, confirmStep, copyBtn, ctx, field, kv, listRow, nav, page, refresh, screen } from './kit'
import { icon } from '../shared/icons'
import { canScanNfc, readCard, readerFormat, setReaderFormat } from './reader'

/** The app's Browse tab (frontend/src/constants/stellarApps.ts), opened in a new tab. */
const APPS: { name: string; url: string; testnetUrl?: string; desc: string; scf?: boolean }[] = [
  { name: 'StellarExpert', url: 'https://stellar.expert/explorer/public', testnetUrl: 'https://stellar.expert/explorer/testnet', desc: 'Explorer' },
  { name: 'Stellar Lab', url: 'https://lab.stellar.org', desc: 'Developer tools' },
  { name: 'Soroswap', url: 'https://app.soroswap.finance', desc: 'Swap tokens', scf: true },
  { name: 'Aquarius', url: 'https://aqua.network', desc: 'Liquidity & rewards', scf: true },
  { name: 'Blend', url: 'https://mainnet.blend.capital', testnetUrl: 'https://testnet.blend.capital', desc: 'Lend & borrow' },
  { name: 'StellarTerm', url: 'https://stellarterm.com', desc: 'Trade' },
  { name: 'Phoenix', url: 'https://app.phoenix-hub.io', desc: 'Swap, pools & staking', scf: true },
  { name: 'DeFindex', url: 'https://app.defindex.io', desc: 'Yield vaults', scf: true },
]

export async function settings() {
  const s = ctx.s
  const fmt = chips<ReaderFormat>([{ label: 'Hex', value: 'hex' }, { label: 'Decimal', value: 'dec' }, { label: 'Decimal, reversed', value: 'dec-rev' }],
    await readerFormat(), (f) => void setReaderFormat(f))
  const notifyErr = h('p', { class: 'err', role: 'alert' })
  const notify = h('input', { type: 'checkbox', role: 'switch', class: 'switch', id: 'notify', checked: s.notify, 'aria-label': 'Payment notifications' }) as HTMLInputElement
  notify.addEventListener('change', async () => {
    notifyErr.textContent = ''
    try {
      // Asked only when turned on, so installing Noir needs no extra permission.
      if (notify.checked && !(await chrome.permissions.request({ permissions: ['notifications'] }))) throw new Error('Chrome didn’t allow notifications.')
      await send({ type: 'setNotify', on: notify.checked })
      await refresh()
    } catch (e) {
      notify.checked = false
      notifyErr.textContent = (e as Error).message
    }
  })
  const lock = chips(AUTO_LOCK_CHOICES.map((m) => ({ label: m < 60 ? `${m} min` : '1 hour', value: m })), s.autoLockMin,
    async (m) => { await send({ type: 'setAutoLock', minutes: m }); await refresh() })
  screen({
    tab: 'settings',
    body: [
      h('h1', {}, 'Settings'),
      h('section', {}, h('h3', {}, 'Security'),
        h('ul', { class: 'list' },
          listRow({ icon: 'lock', title: 'Change password', sub: 'Re-encrypts your phrase on this browser', onClick: changePassword }),
          listRow({ icon: 'phrase', title: 'Show recovery phrase', sub: 'The words that restore this wallet and its cards', onClick: () => reveal('phrase') }),
          listRow({ icon: 'key', title: 'Export secret key', sub: 'The S… key of your main account', onClick: () => reveal('secret') })),
        field('Lock Noir after', lock.el, 'Noir also locks when the browser closes.')),
      h('section', {}, h('h3', {}, 'Notifications'),
        h('ul', { class: 'list' },
          listRow({ icon: 'bell', title: h('label', { for: 'notify' }, 'Payment alerts'), sub: 'When a payment arrives, or a payment finishes after you close Noir', end: notify })),
        notifyErr),
      h('section', {}, h('h3', {}, 'Card reader'),
        h('ul', { class: 'list' },
          listRow({ icon: 'nfc', title: 'Test the reader', sub: 'Tap a card and see its UID and device hash', onClick: testReader })),
        field('What your USB reader types', fmt.el, canScanNfc()
          ? 'This browser has Web NFC: hold cards to the back of the phone. A USB reader works too.'
          : 'Desktop Chrome has no NFC of its own. Use a USB NFC reader in keyboard mode, or type UIDs by hand. Most readers type hex.')),
      h('section', {}, h('h3', {}, 'Connected sites'),
        h('ul', { class: 'list' }, ...(s.origins.length
          ? s.origins.map((o) => listRow({ icon: 'globe', title: h('span', { class: 'mono' }, o),
            end: btn('Disconnect', 'sm', async () => { await send({ type: 'revokeOrigin', origin: o }); await refresh(); void settings() }) }))
          : [h('li', {}, h('span', { class: 'muted small' }, 'No sites connected.'))]))),
      h('section', {}, h('h3', {}, 'Explore Stellar apps'),
        h('ul', { class: 'list' }, ...APPS.map((a) => listRow({
          title: h('span', {}, a.name, a.scf ? h('span', { class: 'pill', style: 'margin-left:6px' }, 'SCF') : null), sub: a.desc,
          end: h('a', { class: 'icon-btn', href: s.network === 'TESTNET' && a.testnetUrl ? a.testnetUrl : a.url, target: '_blank', rel: 'noopener', 'aria-label': `Open ${a.name}`, title: `Open ${a.name}` }, icon('external', 16)),
        })))),
      h('section', {}, h('h3', {}, 'About'),
        h('ul', { class: 'list' },
          listRow({ icon: 'info', title: 'Noir', sub: 'Open source (MIT) · Cards run on Stellar Testnet', value: `v${chrome.runtime.getManifest().version}` }))),
      btn('Remove wallet from this browser', 'danger ghost block', () => confirmStep({
        title: 'Remove Noir from this browser?',
        body: [
          'The encrypted phrase, connected sites and card names are deleted here. Your funds and cards stay on Stellar.',
          h('p', { class: 'warning' }, 'You need your recovery phrase to restore this wallet.'),
        ],
        confirm: 'Remove', danger: true, onCancel: () => void settings(),
        onConfirm: async () => { await send({ type: 'reset' }); await refresh(); nav.tab('wallet') },
      })),
    ],
  })
}

function testReader() {
  readCard({
    title: 'Test the reader', hint: 'Tap any NFC card.', onCancel: () => void settings(),
    accept: async (uid, deviceHash) => {
      page({
        left: back(testReader),
        body: [
          h('h1', {}, 'Card read'),
          kv([['UID', uid, true], ['Device hash', deviceHash, true]]),
          h('p', { class: 'small muted' }, 'The device hash is what Noir’s contracts know the card by: SHA-256 of the UID, the same as the Noir app.'),
        ],
        foot: [btn('Read another', '', testReader), btn('Done', 'gold', () => void settings())],
      })
    },
  })
}

function changePassword() {
  const cur = h('input', { type: 'password', autocomplete: 'current-password', 'aria-label': 'Current password' }) as HTMLInputElement
  const next = h('input', { type: 'password', autocomplete: 'new-password', placeholder: 'At least 8 characters', 'aria-label': 'New password' }) as HTMLInputElement
  const next2 = h('input', { type: 'password', autocomplete: 'new-password', 'aria-label': 'Repeat new password' }) as HTMLInputElement
  const err = h('p', { class: 'err', role: 'alert' })
  const save = btn('Change password', 'gold', () => busy(save, err, async () => {
    if (next.value.length < 8) throw new Error('Use at least 8 characters.')
    if (next.value !== next2.value) throw new Error('The new passwords don’t match.')
    await send({ type: 'changePassword', password: cur.value, next: next.value })
    page({ left: back(() => void settings()), body: [h('h1', {}, 'Password changed'), h('p', { class: 'muted' }, 'Use the new password next time you unlock Noir.')], foot: [btn('Done', 'gold', () => void settings())] })
  }))
  page({
    left: back(() => void settings()),
    body: [h('h1', {}, 'Change password'), field('Current password', cur), field('New password', next), field('Repeat new password', next2), err],
    foot: [btn('Cancel', '', () => void settings()), save],
  })
  cur.focus()
}

function reveal(what: 'phrase' | 'secret') {
  const pw = h('input', { type: 'password', autocomplete: 'current-password', 'aria-label': 'Wallet password' }) as HTMLInputElement
  const err = h('p', { class: 'err', role: 'alert' })
  const out = h('div', { class: 'stack' })
  const go = btn(what === 'phrase' ? 'Show phrase' : 'Show secret key', 'gold', () => busy(go, err, async () => {
    if (what === 'phrase') {
      const { mnemonic } = await send<{ mnemonic: string }>({ type: 'revealMnemonic', password: pw.value })
      out.replaceChildren(h('div', { class: 'words' }, ...mnemonic.split(' ').map((w, i) => h('span', {}, h('i', {}, `${i + 1}`), w))))
    } else {
      const { secret } = await send<{ secret: string }>({ type: 'exportSecret', password: pw.value })
      out.replaceChildren(h('p', { class: 'mono card' }, secret), copyBtn(secret, 'Copy secret key'))
    }
    pw.value = ''
  }))
  pw.addEventListener('keydown', (e) => { if (e.key === 'Enter') go.click() })
  page({
    left: back(() => void settings()),
    body: [
      h('h1', {}, what === 'phrase' ? 'Recovery phrase' : 'Secret key'),
      h('p', { class: 'warning' }, what === 'phrase'
        ? 'Anyone with these words controls your wallet and every card agent. Never type them into a website.'
        : 'Anyone with this key controls your main account. It does not cover your card agents; the recovery phrase does.'),
      field('Wallet password', pw), err, out,
    ],
    foot: [btn('Done', '', () => void settings()), go],
  })
  pw.focus()
}
