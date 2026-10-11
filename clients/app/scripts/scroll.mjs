import {options, startupView} from '../../../tests/fixtures/client-navigation.ts'
import {chromium, _electron, expect} from '@playwright/test'
import assert from 'node:assert/strict'
import {readFileSync, writeFileSync, mkdtempSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'

const config = JSON.parse(readFileSync(process.argv[2], 'utf8'))
let browser, app, page
const errors = []
const metrics = feed => feed.evaluate(node => ({top: node.scrollTop, height: node.scrollHeight, viewport: node.clientHeight,
  gap: Math.max(0, node.scrollHeight - node.scrollTop - node.clientHeight)}))
const bottom = async feed => {
  await expect.poll(async () => (await metrics(feed)).gap).toBeLessThanOrEqual(2)
  assert.ok((await metrics(feed)).top > 100, 'Witness must overflow its viewport')
}
try {
  if (config.executable) {
    const profile = mkdtempSync(join(tmpdir(), 'berry-scroll-profile-'))
    app = await _electron.launch({executablePath: config.executable, args: [`--user-data-dir=${profile}`], timeout: 60000})
    page = await app.firstWindow()
    await page.getByRole('button', {name: 'Connect to a remote machine', exact: true}).click()
  } else {
    browser = await chromium.launch({headless: true})
    page = await browser.newPage({viewport: {width: 1200, height: 800}})
    await page.goto(config.client)
  }
  page.on('pageerror', error => errors.push(error.message))
  await page.getByRole('textbox', {name: 'Machine address', exact: true}).fill(config.machine)
  await page.getByRole('textbox', {name: 'Access token', exact: true}).fill(config.token)
  await page.getByRole('button', {name: 'Connect', exact: true}).click()
  await startupView(page)
  const composer = page.getByRole('textbox', {name: 'Message', exact: true})
  await expect(composer).toBeEditable()
  const send = async name => {
    await composer.fill(name); await composer.press('Enter')
    await expect(page.getByText(new RegExp(`^${name} reply 24`))).toHaveCount(1)
    if (!batches) {
      await options(page)
      await page.getByRole('menuitemcheckbox', {name: 'Activity', exact: true}).click()
    }
    await expect(page.getByLabel('echo: completed', {exact: true})).toHaveCount(++batches * 24)
  }
  let batches = 0
  await send('Initial')
  // Find the actual scroll owner from content. This also runs against an old
  // renderer without the new accessibility labels for a behavioral red check.
  const owner = async locator => locator.evaluateHandle(element => {
    while (element && !['auto', 'scroll'].includes(getComputedStyle(element).overflowY)) element = element.parentElement
    if (!element) throw new Error('No scroll owner')
    return element
  })
  const chat = await owner(page.getByText(/^Initial reply 1\n/))
  const activity = await owner(page.getByLabel('echo: completed', {exact: true}).first())
  await bottom(chat); await bottom(activity)
  await send('Follow')
  await bottom(chat); await bottom(activity)
  for (const feed of [chat, activity]) await feed.evaluate(node => {node.scrollTop -= 400})
  await expect(page.getByRole('button', {name: 'Latest messages', exact: true})).toBeVisible()
  const held = await Promise.all([chat, activity].map(metrics))
  await send('Read older')
  for (const [index, feed] of [chat, activity].entries()) {
    assert.ok(Math.abs((await metrics(feed)).top - held[index].top) <= 2,
      `New content must preserve ${['chat', 'Activity'][index]} reader position: ${JSON.stringify({before: held[index], after: await metrics(feed)})}`)
    assert.ok((await metrics(feed)).height > held[index].height)
  }
  await page.getByRole('button', {name: 'Latest messages', exact: true}).click()
  await activity.evaluate(node => {node.scrollTop = node.scrollHeight})
  await bottom(chat); await bottom(activity)
  await page.setViewportSize({width: 1000, height: 600})
  await bottom(chat); await bottom(activity)
  await send('Resumed')
  await bottom(chat); await bottom(activity)
  await page.screenshot({path: join(config.artifacts, 'following.png')})
  await page.getByRole('button', {name: 'Switch to Output feed', exact: true}).click()
  const service = await page.getByLabel('Service output', {exact: true}).elementHandle()
  await bottom(service)
  let lines = 40
  const append = async () => {
    const response = await fetch(`${config.machine}/resources/services`, {method: 'POST',
      headers: {authorization: `Bearer ${config.token}`, 'content-type': 'application/json'}, body: '{}'})
    assert.ok(response.ok)
    await expect(page.getByLabel('Service output', {exact: true})).toContainText(`Output line ${lines += 40}`)
  }
  await append(); await bottom(service)
  await service.evaluate(node => {node.scrollTop -= 400})
  const reading = await metrics(service)
  await append()
  assert.equal((await metrics(service)).top, reading.top, 'Growing process output preserves reader position')
  await service.evaluate(node => {node.scrollTop = node.scrollHeight})
  await bottom(service)
  await append(); await bottom(service)
  await page.screenshot({path: join(config.artifacts, 'output.png')})
  assert.deepEqual(errors, [])
  writeFileSync(join(config.artifacts, 'report.json'), JSON.stringify({status: 'passed', checks: [
    'initial history', 'new messages and calls follow at end', 'both reader positions preserved above end',
    'manual return resumes follow', 'viewport resize retains end', 'independent chat and Activity state',
    'growing service output follows, preserves reading position, and resumes'], errors}, null, 2))
  console.log('PASS shared feed autoscroll: conversation, Activity and service output')
} catch (error) {
  await page?.screenshot({path: join(config.artifacts, 'failure.png')}).catch(() => {})
  throw error
} finally {await app?.close(); await browser?.close()}
