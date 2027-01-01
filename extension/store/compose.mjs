// Frames the raw captures from store/capture.mjs as 1280×800 Chrome Web Store screenshots.
// Run: node store/capture.mjs <shots> && node store/compose.mjs <shots> [outdir=store/assets]
import { chromium } from 'playwright'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

const [IN, OUT = new URL('./assets', import.meta.url).pathname] = process.argv.slice(2)
if (!IN) { console.error('usage: node store/compose.mjs <shots> [outdir]'); process.exit(1) }

const slides = [
  ['1-approve-tx', 'sign-tx', 'Every signature', 'Approve in plain words.', 'See who gets paid, how much and the network fee before anything is signed.'],
  ['2-home', 'home', 'Your Stellar wallet', 'Noir, in your browser.', 'Balances, USDC and XLM, your Noir tap-to-pay cards and agents in one place.'],
  ['3-connect', 'connect', 'Stellar dApps', 'Sites ask once.', 'Connect to any SEP-43 or Stellar Wallets Kit site, and disconnect it from Settings.'],
  ['4-auth', 'sign-auth', 'Soroban', 'Contract calls, explained.', 'Authorizations show the contract, function and arguments, with warnings when something looks risky.'],
  ['5-welcome', 'welcome', 'Same wallet as the app', 'Import or create.', 'Use your 12-word recovery phrase from the Noir app, or create a new wallet. It never leaves your device.'],
]

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 })
for (const [name, shot, kicker, title, body] of slides) {
  const img = (await readFile(join(IN, `${shot}.png`))).toString('base64')
  await page.setContent(`<!doctype html><html><body style="margin:0;width:1280px;height:800px;overflow:hidden;
    background:radial-gradient(circle at 75% 50%,#1d1810 0,#0a0a0a 55%);font-family:-apple-system,'SF Pro Display','Helvetica Neue',sans-serif;color:#f3ece0">
    <div style="position:absolute;left:96px;top:0;bottom:0;width:520px;display:flex;flex-direction:column;justify-content:center">
      <div style="color:#c9a45c;letter-spacing:.22em;text-transform:uppercase;font-size:20px;font-weight:600">${kicker}</div>
      <div style="font-size:64px;font-weight:700;line-height:1.1;margin:18px 0 26px;letter-spacing:-.02em">${title}</div>
      <div style="font-size:24px;line-height:1.55;color:#b9b2a6">${body}</div>
    </div>
    <div style="position:absolute;right:120px;top:50%;transform:translateY(-50%);border:1px solid #2c2a26;border-radius:28px;overflow:hidden;
      box-shadow:0 30px 80px rgba(0,0,0,.6)"><img src="data:image/png;base64,${img}" style="display:block;height:680px"></div>
  </body></html>`)
  await page.screenshot({ path: join(OUT, `${name}.png`) })
}
await browser.close()
console.log(`wrote ${slides.length} screenshots to ${OUT}`)
