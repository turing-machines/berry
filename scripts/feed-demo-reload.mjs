import {readFile, writeFile, mkdir} from 'node:fs/promises'
import {resolve, join} from 'node:path'
import {createRequire} from 'node:module'
import {setTimeout as delay} from 'node:timers/promises'

const [readyPath, output] = process.argv.slice(2)
const ready = JSON.parse(await readFile(readyPath, 'utf8'))
assert.equal(ready.externalModelRequests, 0)
const {chromium, expect} = createRequire(resolve('clients/app/package.json'))('@playwright/test')
const browser = await chromium.connectOverCDP(`http://127.0.0.1:${ready.debugPort}`)
const page = browser.contexts()[0].pages().find(page => page.url() === ready.windowURL)
await page.emulateMedia({colorScheme: null}); await page.bringToFront(); await mkdir(output)
const feed = page.getByTestId('conversation-history'), samples = []
const wheel = async delta => {
  const box = await feed.boundingBox()
  const before = await feed.evaluate(node => ({top: node.scrollTop, end: node.scrollHeight - node.clientHeight}))
  await page.mouse.move(box.x + 25, box.y + 100); await page.mouse.wheel(0, delta)
  if (delta < 0 ? before.top > 1 : before.top < before.end - 1)
    await expect.poll(() => feed.evaluate(node => node.scrollTop)).not.toBe(before.top)
  await delay(150)
  samples.push(await feed.evaluate((node, delta) => ({delta, top: node.scrollTop, height: node.scrollHeight,
    rows: [...node.querySelectorAll('[data-index]')].map(n => Number(n.dataset.index)),
    cards: [...node.querySelectorAll('iframe')].map(n => ({title: n.title, top: n.getBoundingClientRect().top,
      height: n.getBoundingClientRect().height, visibility: getComputedStyle(n).visibility}))}), delta))
}
try {
  for (let n = 0; n < 3; n++) await wheel(100000)
  await page.reload()
  const home = page.getByRole('button', {name: 'Home', exact: true})
  if (await home.isVisible()) await home.click()
  await expect(page.getByRole('textbox', {name: 'Message', exact: true})).toBeEditable()
  await expect.poll(() => feed.evaluate(node => node.scrollHeight - node.clientHeight)).toBeGreaterThan(0)
  await expect.poll(async () => {
    await wheel(-100000)
    return feed.evaluate(node => node.scrollTop <= 1 && [...node.querySelectorAll('[data-index="0"]')].some(row => getComputedStyle(row).visibility === 'visible'))
  }, {timeout: 15000}).toBe(true)
  const request = feed.getByText('06 · Поля формы', {exact: true})
  for (let n = 0; n < 60; n++) {
    const box = await request.isVisible() ? await request.boundingBox() : null
    if (box && Math.abs(box.y - 110) <= 20) break
    await wheel(box ? Math.max(-400, Math.min(400, box.y - 110)) : 400)
  }
  const card = feed.locator('iframe[title="06 · Поля формы"]')
  await expect(card).toBeVisible()
  let reached = false
  for (let n = 0; n < 60; n++) {
    const box = await card.isVisible() ? await card.boundingBox() : null
    if (box && Math.abs(box.y - 110) <= 20) {reached = true; break}
    await wheel(box ? Math.max(-400, Math.min(400, box.y - 110)) : 400)
  }
  await writeFile(join(output, 'reload.json'), JSON.stringify({reached, samples}, null, 2))
  await page.screenshot({path: join(output, 'reload.png')})
  console.log(JSON.stringify({reached, steps: samples.length, last: samples.at(-1)}))
  assert.ok(reached, 'Reload inspection must reach the form')
} catch (error) {
  console.error(error)
  await writeFile(join(output, 'reload.json'), JSON.stringify({error: String(error), samples}, null, 2))
  await page.screenshot({path: join(output, 'reload.png')}).catch(() => {})
  process.exitCode = 1
} finally {process.exit(process.exitCode ?? 0)}
import assert from 'node:assert/strict'
