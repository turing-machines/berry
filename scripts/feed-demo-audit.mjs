import assert from 'node:assert/strict'
import {readFile, writeFile, mkdir} from 'node:fs/promises'
import {resolve, join} from 'node:path'
import {createRequire} from 'node:module'
import {setTimeout as delay} from 'node:timers/promises'

// Read-only visual inventory of the isolated synthetic feed. Disconnect without
// closing its desktop or local host; leave the user at the beginning of the feed.
const [readyPath, output] = process.argv.slice(2)
assert.ok(readyPath && output, 'Usage: feed-demo-audit.mjs <ready.json> <new-output-directory>')
const ready = JSON.parse(await readFile(readyPath, 'utf8'))
assert.equal(ready.externalModelRequests, 0)
const {chromium} = createRequire(resolve('clients/app/package.json'))('@playwright/test')
const browser = await chromium.connectOverCDP(`http://127.0.0.1:${ready.debugPort}`)
const page = browser.contexts()[0].pages().find(page => page.url() === ready.windowURL)
assert.ok(page)
await mkdir(output)
const errors = [], screens = []
page.on('pageerror', error => errors.push(error.message))
const feed = page.getByTestId('conversation-history')
for (let n = 0; n < 4; n++) {await feed.hover(); await page.mouse.wheel(0, -100000); await delay(350)}
for (let step = 0; step < 110; step++) {
  await delay(350)
  const position = await feed.evaluate(node => ({top: node.scrollTop, height: node.scrollHeight, viewport: node.clientHeight}))
  const frames = []
  for (const frame of page.frames().slice(1)) {
    try {
      const element = await frame.frameElement(), box = await element.boundingBox()
      if (!box || box.y + box.height < 0 || box.y > await page.evaluate(() => innerHeight)) continue
      frames.push({title: await element.getAttribute('title'), box, content: await frame.locator('body').innerText(), overflow: await frame.evaluate(() => ({width: document.documentElement.scrollWidth, viewport: innerWidth}))})
    } catch (error) {if (!frame.isDetached()) throw error}
  }
  const screenshot = `screen-${String(step).padStart(3, '0')}.png`
  await page.screenshot({path: join(output, screenshot)})
  screens.push({screenshot, position, frames, text: await feed.innerText()})
  if (position.top + position.viewport >= position.height - 2 && step > 0) break
  await feed.hover(); await page.mouse.wheel(0, 520)
}
for (let n = 0; n < 4; n++) {await feed.hover(); await page.mouse.wheel(0, -100000); await delay(350)}
await page.bringToFront()
await writeFile(join(output, 'audit.json'), JSON.stringify({at: new Date().toISOString(), artifact: ready.artifact, screens, errors, leftOpen: true}, null, 2))
console.log(JSON.stringify({output, screens: screens.length, errors, leftOpen: true}))
process.exit(0)
