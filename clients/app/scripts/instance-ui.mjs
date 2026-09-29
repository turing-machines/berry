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
  await page.getByRole('button', {name: 'Agents', exact: true}).click()
  await expect(page.getByText('Open an agent instance to use Instance notes.', {exact: true})).toBeVisible()
  await page.getByRole('button', {name: 'Open notebook', exact: true}).click()
  const open = async () => {
    await page.getByRole('button', {name: 'Open graphical interface: Instance notes', exact: true}).click()
    await expect(page.locator('iframe')).toHaveCount(0)
    await page.getByRole('button', {name: 'Open interface: Instance notes', exact: true}).click()
    return page.frameLocator('iframe[title="Instance notes"]')
  }
  let form = await open()
  await form.getByLabel('Note').fill('graphics A')
  await form.getByRole('button', {name: 'Save', exact: true}).click()
  await expect(form.locator('#result')).toContainText('graphics A')
  await page.getByRole('button', {name: 'Open attached agent instance', exact: true}).click()
  const composer = page.getByRole('textbox', {name: 'Message', exact: true})
  await composer.fill('load'); await composer.press('Enter')
  await expect(page.getByText(/"value":\["graphics A"\]/)).toBeVisible()
  await page.screenshot({path: join(config.artifacts, 'conversation-a.png')})
  await page.getByRole('button', {name: 'Agents', exact: true}).click()
  await page.getByRole('button', {name: 'New instance of notebook', exact: true}).click()
  await expect(page.getByRole('button', {name: 'Switch to notebook 2', exact: true})).toHaveAttribute('aria-current', 'page')
  await composer.fill('save: conversation B'); await composer.press('Enter')
  await expect(page.getByText(/"value":\["conversation B"\]/)).toBeVisible()
  form = await open()
  await form.getByRole('button', {name: 'Load saved', exact: true}).click()
  await expect(form.locator('#result')).toContainText('conversation B')
  await expect(form.locator('#result')).not.toContainText('graphics A')
  await page.screenshot({path: join(config.artifacts, 'graphics-b.png')})
  await page.getByRole('button', {name: 'Switch to notebook 1', exact: true}).click()
  form = await open()
  await form.getByRole('button', {name: 'Load saved', exact: true}).click()
  await expect(form.locator('#result')).toContainText('graphics A')
  await expect(form.locator('#result')).not.toContainText('conversation B')
  await page.reload()
  await expect(page.locator('iframe')).toHaveCount(0)
  await expect(page.getByRole('button', {name: 'Open graphical interface: Instance notes', exact: true})).toBeVisible()
  assert.deepEqual(errors, [])
  writeFileSync(join(config.artifacts, 'report.json'), JSON.stringify({status: 'passed', errors,
    scenarios: ['explicit instance offer opening', 'graphics to conversation A', 'conversation to graphics B', 'two instance data keys', 'return to exact attached instance', 'inert reload']}, null, 2))
} catch (error) {
  await page.screenshot({path: join(config.artifacts, 'failure.png')}).catch(() => {})
  throw error
} finally {await browser.close()}
