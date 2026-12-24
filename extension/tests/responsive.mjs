// Layout check: every main screen at popup, side-panel and full-tab widths.
// Fails on horizontal overflow (anything wider than the window, or a page
// that scrolls sideways) and on controls smaller than 24px. Screenshots go
// to $SHOTS when set. Run: npm run test:responsive
import { chromium } from 'playwright'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const DIST = fileURLToPath(new URL('../dist', import.meta.url))
const MNEMONIC = 'illness spike retreat truth genius clock brain pass fit cave bargain toe'
const PASSWORD = 'correct horse battery'
const SHOTS = process.env.SHOTS

// Chrome's side panel is 320px at its narrowest; MetaMask's popup is 360x600.
const SIZES = [
  { name: 'side-panel-min', width: 320, height: 640 },
  { name: 'popup', width: 360, height: 600 },
  { name: 'side-panel-wide', width: 480, height: 800 },
  { name: 'tablet', width: 768, height: 900 },
  { name: 'laptop', width: 1280, height: 800 },
  { name: 'desktop', width: 1920, height: 1080 },
]
const TABS = ['wallet', 'pay', 'cards', 'agents', 'activity', 'settings']
// Screens reached from the wallet's action buttons, by their visible label.
const ACTIONS = ['Send', 'Receive']

const profile = await mkdtemp(join(tmpdir(), 'noir-resp-'))
const ctx = await chromium.launchPersistentContext(profile, {
  channel: 'chromium', headless: true,
  args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`],
})
const problems = []
let checked = 0

/** Everything that sticks out of the window, scrolls sideways or is too small to tap. */
const audit = (page) => page.evaluate(() => {
  const vw = document.documentElement.clientWidth
  const out = []
  if (document.documentElement.scrollWidth > vw + 1) out.push(`page scrolls sideways (${document.documentElement.scrollWidth}px > ${vw}px)`)
  for (const el of document.querySelectorAll('body *')) {
    const r = el.getBoundingClientRect()
    if (!r.width || !r.height) continue
    const cs = getComputedStyle(el)
    if (cs.visibility === 'hidden' || cs.position === 'fixed' && r.top > innerHeight) continue
    // Inside a horizontal scroller (chips, tab strips) overflow is intended.
    let p = el.parentElement, scroller = false
    while (p && p !== document.body) { const o = getComputedStyle(p).overflowX; if (o === 'auto' || o === 'scroll' || o === 'hidden') { scroller = true; break } p = p.parentElement }
    const label = `${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).join('.') : ''} "${(el.textContent || '').trim().slice(0, 30)}"`
    if (!scroller && (r.right > vw + 1 || r.left < -1)) out.push(`sticks out: ${label} (${Math.round(r.left)}–${Math.round(r.right)} of ${vw})`)
    const tappable = el.matches('button, a[href], [role=button], input:not([type=hidden]), select, textarea')
    if (tappable && cs.display !== 'none' && (r.width < 24 || r.height < 24)) out.push(`too small to tap: ${label} (${Math.round(r.width)}×${Math.round(r.height)})`)
    // Text cut off without an ellipsis: content wider than its box and clipped.
    if (el.children.length === 0 && el.scrollWidth > el.clientWidth + 1 && cs.overflow === 'hidden' && cs.textOverflow !== 'ellipsis' && el.clientWidth > 0) out.push(`text clipped: ${label}`)
  }
  return [...new Set(out)].slice(0, 12)
})

try {
  let [sw] = ctx.serviceWorkers()
  sw ??= await ctx.waitForEvent('serviceworker')
  const base = `chrome-extension://${new URL(sw.url()).host}/popup.html`
  const page = await ctx.newPage()
  await page.setViewportSize({ width: 360, height: 600 })
  await page.goto(base)
  await page.getByRole('button', { name: 'I already have a recovery phrase' }).click()
  await page.locator('textarea').fill(MNEMONIC)
  await page.getByRole('button', { name: 'Continue' }).click()
  const pws = page.locator('input[type=password]')
  await pws.nth(0).fill(PASSWORD)
  await pws.nth(1).fill(PASSWORD)
  await page.getByRole('button', { name: 'Create wallet' }).click()
  await page.getByText('Recent activity').waitFor()

  for (const size of SIZES) {
    await page.setViewportSize({ width: size.width, height: size.height })
    const screens = [...TABS.map((t) => ({ name: t, hash: `#tab-${t}` })), ...ACTIONS.map((a) => ({ name: a.toLowerCase(), hash: '#tab-wallet', click: a }))]
    for (const s of screens) {
      await page.goto(base + s.hash)
      await page.reload()  // a hash-only change doesn't re-render the app
      await page.waitForLoadState('domcontentloaded')
      if (s.click) {
        const b = page.getByRole('button', { name: s.click, exact: true }).first()
        // The wallet screen renders after its first reads; wait for it, don't sample once.
        if (!(await b.waitFor({ timeout: 10_000 }).then(() => true, () => false))) { problems.push(`${size.name}/${s.name}: no "${s.click}" button`); continue }
        await b.click()
      }
      await page.waitForTimeout(900)
      const issues = await audit(page)
      checked++
      if (SHOTS) await page.screenshot({ path: join(SHOTS, `${size.name}-${s.name}.png`) })
      for (const i of issues) problems.push(`${size.name} (${size.width}px) / ${s.name}: ${i}`)
    }
  }
} finally {
  await ctx.close()
  await rm(profile, { recursive: true, force: true })
}

console.log(`checked ${checked} screen × size combinations`)
if (problems.length) {
  console.log(problems.map((p) => `  ✗ ${p}`).join('\n'))
  process.exit(1)
}
console.log('  ✓ no overflow, clipped text or tiny tap targets at any size')
