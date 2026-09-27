import {chromium, _electron, expect} from '@playwright/test'
import assert from 'node:assert/strict'
import {readFileSync, writeFileSync, mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

const config = JSON.parse(readFileSync(process.argv[2], 'utf8'))
let app, browser, page
const errors = []
try {
  if (config.executable) {
    app = await _electron.launch({executablePath: config.executable, args: [`--user-data-dir=${mkdtempSync(join(tmpdir(), 'berry-web-profile-'))}`], timeout: 60000})
    page = await app.firstWindow()
    await page.getByRole('button', {name: 'Connect to a remote machine', exact: true}).click()
  } else {
    browser = await chromium.launch({headless: true})
    page = await browser.newPage({viewport: {width: 1140, height: 860}})
    await page.goto(config.client)
  }
  page.setDefaultTimeout(15000)
  page.on('pageerror', error => errors.push(error.message))
  await page.getByRole('textbox', {name: 'Machine address', exact: true}).fill(config.machine)
  await page.getByRole('textbox', {name: 'Access token', exact: true}).fill(config.token)
  await page.getByRole('button', {name: 'Connect', exact: true}).click()
  await expect(page.getByRole('textbox', {name: 'Message', exact: true})).toBeEditable()
  await page.getByRole('button', {name: 'Switch to First site', exact: true}).click()
  const first = page.frameLocator('iframe[title="First site"]')
  await expect(first.locator('#count')).toHaveText('0')
  await first.getByRole('button', {name: 'Increment', exact: true}).click()
  await expect(first.locator('#count')).toHaveText('1')
  const frame = page.frames().find(frame => frame.url().includes('127.0.0.1') && frame !== page.mainFrame())
  assert.ok(frame)
  assert.equal(await frame.evaluate(() => {try {return parent.document.body.innerText} catch (error) {return error.name}}), 'SecurityError')
  assert.equal(await frame.evaluate(() => JSON.stringify(localStorage)).then(value => value.includes(config.token)), false)
  await page.screenshot({path: join(config.artifacts, 'first-site.png')})
  await page.getByRole('button', {name: 'Switch to Second site', exact: true}).click()
  await expect(page.frameLocator('iframe[title="Second site"]').locator('#count')).toHaveText('0')
  await page.getByRole('button', {name: 'Agents', exact: true}).click()
  await expect(page.getByText('Sites and services', {exact: true})).toBeVisible()
  await page.getByRole('button', {name: 'Open First site', exact: true}).click()
  await expect(first.locator('#count')).toHaveText('1')
  await page.reload()
  await page.getByRole('button', {name: 'Switch to First site', exact: true}).click()
  await expect(first.locator('#count')).toHaveText('1')
  await page.getByRole('button', {name: 'Stop service', exact: true}).click()
  await expect(page.locator('iframe[title="First site"]')).toHaveCount(0)
  await expect(page.getByRole('button', {name: 'Switch to First site', exact: true})).toHaveCount(0)
  await page.getByRole('button', {name: 'Switch to Second site', exact: true}).click()
  await expect(page.frameLocator('iframe[title="Second site"]').locator('#count')).toHaveText('0')
  assert.deepEqual(errors, [])
  writeFileSync(join(config.artifacts, 'report.json'), JSON.stringify({status: 'passed', delivery: config.executable ? 'installed Windows renderer' : 'exported web renderer',
    scenarios: ['static UI without inference', 'origin and token isolation', 'independent sites', 'view reopen', 'reload', 'explicit stop'], errors}, null, 2))
} catch (error) {
  if (page && !page.isClosed()) await page.screenshot({path: join(config.artifacts, 'failure.png')}).catch(() => {})
  throw error
} finally {await app?.close(); await browser?.close()}
