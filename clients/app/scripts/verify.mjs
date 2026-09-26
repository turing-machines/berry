import { chromium, expect } from '@playwright/test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const config = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const browser = config.cdp ? await chromium.connectOverCDP(config.cdp) : await chromium.launch({ headless: true,
  ...(process.env.BERRY_CHROMIUM ? { executablePath: process.env.BERRY_CHROMIUM } : {}) })
const context = config.cdp ? browser.contexts()[0] : await browser.newContext({ viewport: { width: 1140, height: 860 }, colorScheme: 'light' })
const page = config.cdp ? context.pages()[0] : await context.newPage()
const errors = []
let interrupting = false
const transportErrors = []
page.on('pageerror', error => errors.push(error.message))
page.on('console', message => {
  if (message.type() !== 'error') return
  if (interrupting && /net::ERR_INTERNET_DISCONNECTED/.test(message.text())) transportErrors.push(message.text())
  else errors.push(message.text())
})
page.setDefaultTimeout(15000)
try {
  await page.goto(config.client)
  if (config.cdp) {
    if (await page.getByRole('button', { name: 'Settings', exact: true }).isVisible()) {
      await page.getByRole('button', { name: 'Settings', exact: true }).click()
      await page.getByRole('button', { name: 'Disconnect', exact: true }).click()
    }
    await page.getByRole('button', { name: 'Connect to a remote machine', exact: true }).click()
  }
  await page.getByRole('textbox', { name: 'Machine address', exact: true }).fill(config.machine)
  await page.getByRole('textbox', { name: 'Access token', exact: true }).fill(config.token)
  await page.getByRole('button', { name: 'Connect', exact: true }).click()
  const composer = page.getByRole('textbox', { name: 'Message', exact: true })
  await expect(composer).toBeEditable()
  await expect(page.getByRole('button', { name: 'New conversation', exact: true })).toHaveCount(0)
  await composer.click()
  await page.keyboard.type('First line')
  await composer.press('Shift+Enter')
  await composer.press('x')
  await expect(composer).toHaveValue('First line\nx')
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('button', { name: 'Dark', exact: true }).click()
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe('dark')
  await page.getByRole('button', { name: 'Switch to chat', exact: true }).click()
  const darkScrollbar = await composer.evaluate(element => getComputedStyle(element).scrollbarColor)
  await page.getByRole('button', { name: 'Activity', exact: true }).click()
  const splitter = page.getByRole('separator', { name: 'Resize dock' })
  const before = Number(await splitter.getAttribute('aria-valuenow'))
  const bounds = await splitter.boundingBox()
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + 120)
  await page.mouse.down()
  await page.mouse.move(bounds.x - 80, bounds.y + 120, { steps: 8 })
  await page.mouse.up()
  await expect.poll(async () => Number(await splitter.getAttribute('aria-valuenow'))).toBeGreaterThan(before + 60)
  await splitter.focus()
  await page.keyboard.press('Home')
  await expect(splitter).toHaveAttribute('aria-valuenow', '280')
  await page.keyboard.press('ArrowLeft')
  await expect(splitter).toHaveAttribute('aria-valuenow', '304')
  await page.getByRole('button', { name: 'Close activity', exact: true }).click()
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('button', { name: 'Light', exact: true }).click()
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe('light')
  await page.getByRole('button', { name: 'Switch to chat', exact: true }).click()
  await expect.poll(() => composer.evaluate(element => getComputedStyle(element).scrollbarColor)).not.toBe(darkScrollbar)
  await expect(composer).toHaveValue('First line\nx')
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Attach files', exact: true }).click()
  await (await chooser).setFiles(config.files)
  await expect(page.getByRole('button', { name: 'Remove chart.png', exact: true })).toBeVisible()
  await page.screenshot({ path: join(config.artifacts, 'composer-dark.png') })
  await composer.fill('Inspect these attachments')
  await composer.press('Enter')
  await expect(page.getByText('Attachments received.', { exact: true })).toBeVisible()
  await expect(composer).toHaveValue('')
  await page.getByRole('button', { name: 'Open chart.png', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Download file', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Open in side dock', exact: true }).click()
  await page.screenshot({ path: join(config.artifacts, 'image-dock-dark.png') })
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download file', exact: true }).click()
  await (await download).saveAs(join(config.artifacts, 'downloaded.png'))
  await page.getByRole('button', { name: 'Close viewer', exact: true }).click()
  await page.getByRole('button', { name: 'Open note.txt', exact: true }).click()
  await expect(page.getByText('A local attachment preview.', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Close viewer', exact: true }).click()
  await page.getByRole('button', { name: 'Open document.pdf', exact: true }).click()
  await expect(page.locator('iframe[title="document.pdf"]')).toBeVisible()
  await page.getByRole('button', { name: 'Close viewer', exact: true }).click()
  await page.getByRole('button', { name: 'Open clip.mp4', exact: true }).click()
  await expect.poll(() => page.locator('video[controls]').evaluate(video => video.readyState)).toBeGreaterThan(0)
  await page.getByRole('button', { name: 'Close viewer', exact: true }).click()
  await expect.poll(() => page.locator('audio').evaluate(audio => audio.readyState)).toBeGreaterThan(0)
  await composer.fill('Preserve this draft')
  let failures = 0, unavailable = true
  const eventRequests = []
  const events = config.machine + '/ports/**/events*'
  await page.route(events, route => {
    eventRequests.push(route.request().url())
    if (unavailable) { failures++; return route.abort('internetdisconnected') }
    return route.continue()
  })
  interrupting = true
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect.poll(() => failures, { timeout: 12000 }).toBe(5)
  await expect(page.getByText('Connection interrupted. Reconnecting automatically…', { exact: true })).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Reconnect', exact: true })).toHaveCount(0)
  await expect(composer).toHaveValue('Preserve this draft')
  await expect(page.getByText('Attachments received.', { exact: true })).toHaveCount(1)
  unavailable = false
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled({ timeout: 12000 })
  await expect(page.getByText('Connection interrupted. Reconnecting automatically…', { exact: true })).toHaveCount(0)
  await expect(composer).toHaveValue('Preserve this draft')
  expect(eventRequests.length).toBe(6)
  expect(new Set(eventRequests.map(url => new URL(url).searchParams.get('after'))).size).toBe(1)
  interrupting = false
  await page.unroute(events)
  await page.reload()
  await expect(composer).toHaveValue('Preserve this draft')
  await expect(page.getByText('Attachments received.', { exact: true })).toHaveCount(1)
  const headers = { authorization: `Bearer ${config.token}`, 'content-type': 'application/json' }
  const info = await (await fetch(config.machine + '/machine', { headers })).json()
  await fetch(config.machine + '/executions/' + encodeURIComponent(info.executionId) + '/cancel', { method: 'POST', headers, body: '{}' })
  await expect(page.getByText('Response stopped. You can continue here.', { exact: true })).toBeVisible()
  await expect(composer).toBeEditable()
  await composer.click()
  await page.keyboard.press('ControlOrMeta+A')
  await page.keyboard.type('Continue after stopping')
  await expect(composer).toHaveValue('Continue after stopping')
  await composer.press('Enter')
  await expect(page.getByText('Continued in the same chat.', { exact: true })).toBeVisible()
  await page.reload()
  await expect(page.getByText('Attachments received.', { exact: true })).toHaveCount(1)
  await expect(page.getByText('Continued in the same chat.', { exact: true })).toHaveCount(1)
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('button', { name: 'Light', exact: true }).click()
  await page.getByRole('button', { name: 'Switch to chat', exact: true }).click()
  await page.screenshot({ path: join(config.artifacts, 'conversation-light.png') })
  if (!config.cdp) {
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(composer).toBeVisible()
    await page.screenshot({ path: join(config.artifacts, 'narrow-web.png') })
    expect(await page.evaluate(() => document.body.scrollWidth)).toBeLessThanOrEqual(390)
  }
  expect(errors).toEqual([])
  writeFileSync(join(config.artifacts, 'browser-report.json'), JSON.stringify({ status: 'passed', errors,
    recovery: { failures, attempts: eventRequests.length, transportErrors: transportErrors.length },
    target: config.cdp ? 'Windows Electron' : 'Chromium web' }, null, 2))
} finally { await browser.close() }
