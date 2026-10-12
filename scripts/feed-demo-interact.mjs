import assert from 'node:assert/strict'
import {readFile, writeFile, mkdir} from 'node:fs/promises'
import {resolve, join} from 'node:path'
import {createRequire} from 'node:module'
import {setTimeout as delay} from 'node:timers/promises'

const [readyPath, output, mode] = process.argv.slice(2)
const ready = JSON.parse(await readFile(readyPath, 'utf8'))
assert.equal(ready.externalModelRequests, 0)
const {chromium, expect} = createRequire(resolve('clients/app/package.json'))('@playwright/test')
const browser = await chromium.connectOverCDP(`http://127.0.0.1:${ready.debugPort}`)
const page = browser.contexts()[0].pages().find(page => page.url() === ready.windowURL)
assert.ok(page)
// Keep the user's system theme when attaching to an already open desktop.
await page.emulateMedia({colorScheme: null})
await page.bringToFront()
await mkdir(output)
const feed = page.getByTestId('conversation-history'), evidence = {errors: []}
page.on('pageerror', error => evidence.errors.push(error.message))
page.setDefaultTimeout(10000)
const wheel = async delta => {const box = await feed.boundingBox(); await page.mouse.move(box.x + 30, box.y + 100); await page.mouse.wheel(0, delta); await delay(450)}
const top = async () => {for (let n = 0; n < 3; n++) await wheel(-100000)}
const card = async title => {
  const iframe = feed.locator(`iframe[title="${title}"]`)
  for (let n = 0; n < 50; n++) {
    const box = await iframe.isVisible() ? await iframe.boundingBox() : null
    if (box) {
      if (Math.abs(box.y - 110) > 20) {await wheel(box.y - 110); continue}
      return {frame: await (await iframe.elementHandle()).contentFrame(), iframe}
    }
    await wheel(400)
  }
  throw Error('Could not reach ' + title)
}
const screenshot = name => page.screenshot({path: join(output, name + '.png')})
await top()
if (mode === 'geometry' || mode === 'geometry-fix' || mode === 'image') {
  const image = await card('02 · Изображение, профиль, метки')
  if (mode === 'geometry-fix') {await image.frame.evaluate(() => {document.documentElement.style.overflow='hidden'}); await delay(700)}
  evidence.image = []
  for (let n = 0; n < 20; n++) {
    evidence.image.push(await image.frame.evaluate(() => ({viewport: innerHeight, width: innerWidth,
      html: {height: document.documentElement.scrollHeight, client: document.documentElement.clientHeight, width: document.documentElement.clientWidth, overflow: getComputedStyle(document.documentElement).overflow},
      body: {height: document.body.scrollHeight, box: document.body.getBoundingClientRect().height},
      footer: {hidden: getComputedStyle(document.querySelector('footer')).display, box: document.querySelector('footer').getBoundingClientRect().height},
      card: document.querySelector('main').getBoundingClientRect().height})))
    await delay(100)
  }
  await screenshot('image-card')
  if (mode === 'image') {
    await writeFile(join(output, 'geometry.json'), JSON.stringify(evidence, null, 2))
    await page.bringToFront(); process.exit(0)
  }
  const overlays = await card('08 · Подсказки и всплывающие окна')
  await overlays.frame.getByRole('button', {name: 'Открыть Drawer', exact: true}).click()
  await delay(1200)
  await screenshot('drawer-settled')
  evidence.drawer = await overlays.frame.getByRole('dialog').boundingBox()
  await page.keyboard.press('Escape')
  await writeFile(join(output, 'geometry.json'), JSON.stringify(evidence, null, 2))
  await page.bringToFront()
  console.log(JSON.stringify(evidence)); process.exit(0)
}
const form = await card('06 · Поля формы')
const input = form.frame.getByLabel('Название проекта', {exact: true})
const original = await input.inputValue(), draft = 'Сохрани меня после прокрутки'
await input.fill(draft)
await form.frame.getByRole('combobox').click()
await screenshot('select')
await page.keyboard.press('Escape')
await screenshot('form-before')
for (let n = 0; n < 4; n++) await wheel(1000)
evidence.formDetached = form.frame.isDetached()
await top()
const restored = await card('06 · Поля формы')
evidence.form = {expected: draft, actual: await restored.frame.getByLabel('Название проекта', {exact: true}).inputValue()}
await screenshot('form-after')
await restored.frame.getByLabel('Название проекта', {exact: true}).fill(original)
const overlays = await card('08 · Подсказки и всплывающие окна')
await overlays.frame.getByRole('button', {name: 'Открыть Dialog', exact: true}).click()
await screenshot('dialog')
evidence.dialog = await overlays.frame.getByRole('dialog').boundingBox()
await page.keyboard.press('Escape')
await overlays.frame.getByRole('button', {name: 'Открыть Drawer', exact: true}).click()
await screenshot('drawer')
evidence.drawer = await overlays.frame.getByRole('dialog').boundingBox()
await page.keyboard.press('Escape')
await overlays.frame.getByRole('button', {name: 'Открыть подсказку', exact: true}).click()
await screenshot('popover')
await page.keyboard.press('Escape')
for (let n = 0; n < 3; n++) await wheel(100000)
await page.getByRole('button', {name: 'Open interface: HTML interface', exact: true}).click()
await expect(feed.locator('iframe[title="HTML interface"]')).toBeVisible()
await screenshot('html')
await wheel(100000)
await page.getByRole('button', {name: 'Open interface: A2UI interface', exact: true}).click()
await expect(feed.locator('iframe[title="A2UI interface"]')).toBeVisible()
await delay(500); await screenshot('a2ui')
await top()
await page.bringToFront()
await writeFile(join(output, 'interactions.json'), JSON.stringify(evidence, null, 2))
console.log(JSON.stringify(evidence))
process.exit(0)
