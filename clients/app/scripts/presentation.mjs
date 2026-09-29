import {chromium, expect} from '@playwright/test'
import assert from 'node:assert/strict'
import {readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'

const config = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const profile = join(config.artifacts, 'browser-profile')
let browser = await chromium.launchPersistentContext(profile, {headless: true, channel: 'chromium', viewport: {width: 1140, height: 900}})
let page = await browser.newPage()
const errors = []
page.on('pageerror', error => errors.push(error.message))
page.setDefaultTimeout(15000)
try {
  await page.goto(config.client)
  await page.getByRole('textbox', {name: 'Machine address', exact: true}).fill(config.machine)
  await page.getByRole('textbox', {name: 'Access token', exact: true}).fill(config.token)
  await page.getByRole('button', {name: 'Connect', exact: true}).click()
  await expect(page.getByText('Before the form', {exact: true})).toBeVisible()
  await expect(page.getByText('After the form', {exact: true})).toBeVisible()
  await expect(page.locator('iframe')).toHaveCount(0)
  await page.getByRole('button', {name: 'Open interface: Shared form', exact: true}).click()
  let form = page.frameLocator('iframe[title="Shared form"]')
  await form.getByLabel('Note').fill('from conversation')
  let interrupted = false
  await page.route('**/resources/ui', async route => {
    const command = route.request().postDataJSON()
    if (interrupted || command?.operation !== 'act' || command.action !== 'save') return route.continue()
    interrupted = true
    await route.fetch() // Machine accepted the action; deliberately lose its reply.
    await route.abort('failed')
  })
  await form.getByRole('button', {name: 'Save', exact: true}).click()
  await expect(form.locator('#result')).not.toBeEmpty()
  const frame = page.frames().find(frame => frame !== page.mainFrame())
  assert.ok(frame)
  assert.equal(await frame.evaluate(() => {try {return parent.document.body.innerText} catch (error) {return error.name}}), 'SecurityError')
  assert.equal(await frame.evaluate(() => JSON.stringify(sessionStorage)).then(value => value.includes(config.token)), false)
  const escaped = await frame.evaluate(() => new Promise(resolve => {
    const channel = new MessageChannel()
    channel.port1.onmessage = event => {channel.port1.close(); resolve(event.data)}
    parent.postMessage({protocol: 'berry.ui/1', command: {operation: 'submit', action: 'save', input: 'escape', requestId: 'escape', source: {surface: 'other', revision: 1}}}, '*', [channel.port2])
  }))
  assert.match(escaped.error, /Unknown UI bridge operation/)
  // A sibling/parent window cannot use the mounted frame's host bridge.
  const spoofed = await page.evaluate(() => new Promise(resolve => {
    const frame = document.querySelector('iframe')
    const channel = new MessageChannel()
    const timer = setTimeout(() => {channel.port1.close(); resolve('ignored')}, 100)
    channel.port1.onmessage = () => {clearTimeout(timer); channel.port1.close(); resolve('accepted')}
    window.dispatchEvent(new MessageEvent('message', {source: window, origin: new URL(frame.src).origin,
      data: {protocol: 'berry.ui/1', command: {operation: 'pending'}}, ports: [channel.port2]}))
  }))
  assert.equal(spoofed, 'ignored')
  const originalURL = frame.url()
  const retained = await page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.startsWith('berry:ui-outbox:')).map(([, value]) => JSON.parse(value)).flat())
  assert.equal(retained.length, 1)
  assert.equal(retained[0].input, 'from conversation')
  assert.equal(retained[0].receipt, undefined)
  // Destroy both the view and browser process; the new mount has no old origin storage.
  await browser.close()
  browser = await chromium.launchPersistentContext(profile, {headless: true, channel: 'chromium', viewport: {width: 1140, height: 900}})
  page = await browser.newPage()
  page.on('pageerror', error => errors.push(error.message))
  page.setDefaultTimeout(15000)
  await page.goto(config.client)
  await page.getByRole('textbox', {name: 'Machine address', exact: true}).fill(config.machine)
  await page.getByRole('textbox', {name: 'Access token', exact: true}).fill(config.token)
  await page.getByRole('button', {name: 'Connect', exact: true}).click()
  await expect(page.getByRole('button', {name: 'Recover action: save', exact: true})).toBeVisible()
  await expect(page.locator('iframe')).toHaveCount(0)
  await page.screenshot({path: join(config.artifacts, 'pending-after-restart.png')})
  await page.getByRole('button', {name: 'Open interface: Shared form', exact: true}).click()
  form = page.frameLocator('iframe[title="Shared form"]')
  await expect(form.getByRole('button', {name: 'Retry pending', exact: true})).toBeVisible()
  const reopenedFrame = page.frames().find(frame => frame !== page.mainFrame())
  assert.ok(reopenedFrame)
  assert.notEqual(new URL(reopenedFrame.url()).origin, new URL(originalURL).origin)
  await form.getByRole('button', {name: 'Retry pending', exact: true}).click()
  await expect(form.locator('#result')).toContainText('from conversation')
  await page.screenshot({path: join(config.artifacts, 'conversation.png')})
  await page.getByRole('button', {name: 'Resources', exact: true}).click()
  await page.getByRole('button', {name: 'View interface: Shared form', exact: true}).click()
  await expect(page.locator('iframe')).toHaveCount(0)
  await page.getByRole('button', {name: 'Open interface: Shared form', exact: true}).click()
  await form.getByRole('button', {name: 'Load saved', exact: true}).click()
  await expect(form.locator('#result')).toContainText('from conversation')
  await form.getByLabel('Note').fill('from page')
  await form.getByRole('button', {name: 'Save', exact: true}).click()
  await expect(form.locator('#result')).toContainText('from page')
  await page.screenshot({path: join(config.artifacts, 'standalone.png')})
  await page.getByRole('button', {name: 'Close interface', exact: true}).click()
  await expect(page.locator('iframe')).toHaveCount(0)
  await page.getByRole('button', {name: 'Agents', exact: true}).click()
  await page.getByRole('button', {name: 'Open graphical interface: Packaged notes', exact: true}).click()
  await expect(page.locator('iframe')).toHaveCount(0)
  await page.getByRole('button', {name: 'Open interface: Packaged notes', exact: true}).click()
  const packaged = page.frameLocator('iframe[title="Packaged notes"]')
  await packaged.getByRole('button', {name: 'Load saved', exact: true}).click()
  await expect(packaged.locator('#result')).toContainText('from page')
  await page.screenshot({path: join(config.artifacts, 'declared-interface.png')})
  await page.reload()
  await expect(page.getByText('Before the form', {exact: true})).toBeVisible()
  await expect(page.locator('iframe')).toHaveCount(0)
  assert.deepEqual(errors, [])
  writeFileSync(join(config.artifacts, 'report.json'), JSON.stringify({status: 'passed', errors,
    scenarios: ['inert conversation replay', 'ordinary HTML in chat and page', 'origin isolation and bounded frame bridge', 'lost acknowledgement, browser restart and new mount origin', 'retained application data', 'close without cancelling work', 'declared interface from Agents']}, null, 2))
} catch(error) {
  await page.screenshot({path: join(config.artifacts, 'failure.png')}).catch(() => {})
  throw error
} finally { await browser.close() }
