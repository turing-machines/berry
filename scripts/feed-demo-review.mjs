import assert from 'node:assert/strict'
import {readFile, writeFile, mkdir} from 'node:fs/promises'
import {resolve, join} from 'node:path'
import {createRequire} from 'node:module'
import {setTimeout as delay} from 'node:timers/promises'

// Inspect only the synthetic interactive showcase. Keep its window and local
// host alive; this process merely disconnects its own debugging connection.
const [readyPath, output, ...extra] = process.argv.slice(2)
assert.ok(readyPath && output && !extra.length, 'Usage: feed-demo-review.mjs <ready.json> <new-output-directory>')
const ready = JSON.parse(await readFile(readyPath, 'utf8'))
assert.equal(ready.externalModelRequests, 0)
assert.equal(ready.catalogComponents, 38)
assert.equal(ready.leftOpen, true)
const {chromium, expect} = createRequire(resolve('clients/app/package.json'))('@playwright/test')
const browser = await chromium.connectOverCDP(`http://127.0.0.1:${ready.debugPort}`)
const page = browser.contexts()[0].pages().find(page => page.url() === ready.windowURL)
assert.ok(page, 'Expected the exact synthetic showcase page')
const feed = page.getByTestId('conversation-history')
await expect(feed).toBeVisible()
await mkdir(output)
for (let n = 0; n < 4; n++) {await feed.hover(); await page.mouse.wheel(0, -100000); await delay(400)}
const titles = new Set(), errors = [], witness = {video: false, editableForm: false}
page.on('pageerror', error => errors.push(error.message))
for (let step = 0; step < 100; step++) {
  for (const title of await feed.locator('iframe').evaluateAll(nodes => nodes.map(node => node.title))) titles.add(title)
  if (!witness.video) {
    const preview = feed.getByRole('button', {name: 'Open preview.mp4', exact: true}).first()
    if (await preview.isVisible()) {
      await preview.click()
      const dialog = page.getByRole('dialog', {name: 'File viewer', exact: true})
      const video = dialog.locator('video').first()
      await expect(video).toBeVisible()
      await expect.poll(() => video.evaluate(node => node.readyState)).toBeGreaterThanOrEqual(2)
      await video.evaluate(async node => {node.muted = true; await node.play()})
      await expect.poll(() => video.evaluate(node => node.currentTime)).toBeGreaterThan(0.1)
      await video.evaluate(node => node.pause())
      await page.screenshot({path: join(output, 'video.png')})
      await page.getByRole('button', {name: 'Close viewer', exact: true}).click()
      witness.video = true
    }
  }
  if (!witness.editableForm) for (const frame of page.frames()) {
    try {
    const input = frame.getByLabel('Название проекта', {exact: true})
    if (await input.isVisible()) {
      const original = await input.inputValue()
      await input.fill('Проверка локальной формы')
      await expect(input).toHaveValue('Проверка локальной формы')
      await input.fill(original)
      await page.screenshot({path: join(output, 'form.png')})
      witness.editableForm = true
      break
    }
    } catch (error) {
      // Scrolling deliberately releases off-screen virtual rows and their
      // frames. Observe the next mounted frame; retain every other failure.
      if (!frame.isDetached()) throw error
    }
  }
  if (step % 15 === 0) await page.screenshot({path: join(output, `feed-${step}.png`)})
  if (await feed.getByText(/Все 38 компонентов каталога показаны выше/).isVisible()) break
  await feed.hover(); await page.mouse.wheel(0, 540); await delay(200)
}
for (let n = 0; n < 4; n++) {await feed.hover(); await page.mouse.wheel(0, -100000); await delay(400)}
await page.screenshot({path: join(output, 'top.png')})
await page.bringToFront()
await writeFile(join(output, 'review.json'), JSON.stringify({at: new Date().toISOString(), artifact: ready.artifact,
  titles: [...titles], witness, errors, leftOpen: true}, null, 2))
assert.equal(witness.video, true, 'Expected playable video in the showcase')
assert.equal(witness.editableForm, true, 'Expected editable local form in the showcase')
assert.equal(errors.length, 0, 'Expected no unhandled JavaScript exceptions during review')
console.log(JSON.stringify({review: join(output, 'review.json'), witness, frames: titles.size, leftOpen: true}))
process.exit(0)
