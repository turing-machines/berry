import {chromium, expect} from '@playwright/test'
import assert from 'node:assert/strict'
import {readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'

const config = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const browser = await chromium.launch({headless: true, channel: 'chromium'})
const page = await browser.newPage({viewport: {width: 1140, height: 900}})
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
  const form = page.frameLocator('iframe[title="Shared form"]')
  await form.getByLabel('Note').fill('from conversation')
  let interrupted = false
  await page.route('**/api/calls/save', async route => {
    if (interrupted) return route.continue()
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
  await frame.goto(frame.url())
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
    scenarios: ['inert conversation replay', 'ordinary HTML in chat and page', 'origin isolation', 'lost acknowledgement and frame reload', 'retained application data', 'close without cancelling work', 'declared interface from Agents']}, null, 2))
} catch(error) {
  await page.screenshot({path: join(config.artifacts, 'failure.png')}).catch(() => {})
  throw error
} finally { await browser.close() }
