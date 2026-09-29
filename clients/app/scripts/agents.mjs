import { chromium, _electron, expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, mkdtempSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const config = JSON.parse(readFileSync(process.argv[2], 'utf8'))
let app, browser, page
const errors = []
const requests = []
const profile = config.executable ? mkdtempSync(join(tmpdir(), 'berry-agents-profile-')) : undefined
try {
  if (config.executable) {
    app = await _electron.launch({ executablePath: config.executable, args: [`--user-data-dir=${profile}`, `--client-port=${new URL(config.client).port}`], timeout: 60000 })
    page = await app.firstWindow()
    await page.getByRole('button', { name: 'Connect to a remote machine', exact: true }).click()
  } else {
    browser = await chromium.launch({ headless: true, ...(process.env.BERRY_CHROMIUM ? { executablePath: process.env.BERRY_CHROMIUM } : {}) })
    page = await browser.newPage({ viewport: { width: 1140, height: 860 } })
    await page.goto(config.client)
  }
  page.on('pageerror', error => errors.push(error.message))
  page.on('requestfailed', request => requests.push({ path: new URL(request.url()).pathname, error: request.failure()?.errorText }))
  page.setDefaultTimeout(15000)
  await page.getByRole('textbox', { name: 'Machine address', exact: true }).fill(config.machine)
  await page.getByRole('textbox', { name: 'Access token', exact: true }).fill(config.token)
  await page.getByRole('button', { name: 'Connect', exact: true }).click()
  const composer = page.getByRole('textbox', { name: 'Message', exact: true })
  await expect(composer).toBeEditable()
  await expect(page.getByRole('button', { name: 'Chat', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Switch to tutor', exact: true })).toHaveCount(0)
  await composer.fill('Primary message')
  await composer.press('Enter')
  await expect(page.getByText('assistant: Primary message', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Switch to assistant', exact: true })).toBeVisible()
  await composer.fill('Primary draft')
  await page.getByRole('button', { name: 'Agents', exact: true }).click()
  await expect(page.getByText('finite', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Open finite', exact: true })).toHaveCount(0)
  await expect(page.getByText('internal', { exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Open unavailable', exact: true })).toBeDisabled()
  await expect(page.getByText('Unavailable: Installation permission exceeds the machine grant: retired', { exact: true })).toBeVisible()
  await page.screenshot({ path: join(config.artifacts, 'agents.png') })
  await page.getByRole('button', { name: 'Open tutor', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Switch to tutor', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: /^Switch to / })).toHaveCount(2)
  await expect(page.getByRole('button', { name: 'Switch to tutor', exact: true })).toHaveAttribute('aria-current', 'page')
  await expect(composer).toHaveValue('')
  await expect(page.getByText('assistant: Primary message', { exact: true })).toHaveCount(0)
  await composer.fill('Tutor message')
  await composer.press('Enter')
  await expect(page.getByText('tutor: Tutor message', { exact: true })).toBeVisible()
  await composer.fill('Tutor draft')
  await page.getByRole('button', { name: 'Switch to assistant', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Switch to assistant', exact: true })).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('button', { name: 'Switch to tutor', exact: true })).not.toHaveAttribute('aria-current', 'page')
  await expect(composer).toHaveValue('Primary draft')
  await expect(page.getByText('tutor: Tutor message', { exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Switch to tutor', exact: true }).click()
  await expect(composer).toHaveValue('Tutor draft')
  const request = async (path, body) => {
    const response = await fetch(config.machine + path, { headers: { authorization: `Bearer ${config.token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      method: body ? 'POST' : 'GET', ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(5000) })
    assert.ok(response.ok)
    return response.json()
  }
  const tutor = (await request('/machine')).agents.find(agent => agent.name === 'tutor')
  await request(`/executions/${encodeURIComponent(tutor.executionId)}/cancel`, {})
  await expect(page.getByText('Response stopped. You can continue here.', { exact: true })).toHaveCount(0)
  await expect.poll(async () => (await request(`/executions/${encodeURIComponent(tutor.executionId)}`)).outcome?.status).toBe('cancelled')
  await composer.press('Enter')
  await expect(page.getByText('tutor: Tutor draft', { exact: true })).toBeVisible()
  await composer.fill('Draft after restart')
  await page.reload()
  await expect(composer).toHaveValue('Draft after restart')
  await expect(page.getByRole('button', { name: /^Switch to / })).toHaveCount(2)
  await expect(page.getByRole('button', { name: 'Switch to tutor', exact: true })).toHaveAttribute('aria-current', 'page')
  await expect(page.getByText('tutor: Tutor message', { exact: true })).toHaveCount(1)
  await expect(page.getByText('tutor: Tutor draft', { exact: true })).toHaveCount(1)
  await page.getByRole('button', {name: 'Agents', exact: true}).click()
  await expect(page.getByRole('button', {name: 'New instance of assistant', exact: true})).toHaveCount(0)
  await page.getByRole('button', {name: 'New instance of tutor', exact: true}).click()
  await expect(page.getByRole('button', {name: 'Switch to tutor 2', exact: true})).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('button', {name: /^Switch to /})).toHaveCount(3)
  await expect(composer).toHaveValue('')
  await expect(page.getByText('tutor: Tutor message', {exact: true})).toHaveCount(0)
  await composer.fill('Independent message'); await composer.press('Enter')
  await expect(page.getByText('tutor: Independent message', {exact: true})).toBeVisible()
  await composer.fill('Independent draft')
  await page.getByRole('button', {name: 'Switch to tutor 1', exact: true}).click()
  await expect(composer).toHaveValue('Draft after restart')
  await expect(page.getByText('tutor: Independent message', {exact: true})).toHaveCount(0)
  await page.getByRole('button', {name: 'Switch to tutor 2', exact: true}).click()
  await expect(composer).toHaveValue('Independent draft')
  await expect(page.getByRole('button', {name: 'Switch to tutor 2', exact: true})).toHaveAttribute('aria-current', 'page')
  await page.reload()
  await expect(composer).toHaveValue('Independent draft')
  await expect(page.getByRole('button', {name: 'Switch to tutor 2', exact: true})).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('button', { name: 'New conversation', exact: true })).toHaveCount(0)
  await page.getByRole('button', {name: 'Agents', exact: true}).click()
  await page.getByRole('button', {name: 'Remove tutor', exact: true}).click()
  await expect(page.getByRole('button', {name: 'Open tutor', exact: true})).toHaveCount(0)
  await expect(page.getByRole('button', {name: /^Switch to tutor/})).toHaveCount(2)
  await page.getByRole('button', {name: 'Switch to tutor 2', exact: true}).click()
  await page.reload()
  await expect(composer).toBeEditable()
  await expect(composer).toHaveValue('Independent draft')
  await expect(page.getByText('tutor: Independent message', {exact: true})).toBeVisible()
  await composer.press('Enter')
  await expect(page.getByText('tutor: Independent draft', {exact: true})).toBeVisible()
  await page.screenshot({ path: join(config.artifacts, 'tutor.png') })
  // Closing views does not stop work. Stop each bounded execution explicitly
  // so the next explicit message must use the retained continuation mechanism.
  const instances = (await request('/instances')).items.filter(item => item.name === 'tutor')
  assert.equal(instances.length, 2)
  for (const instance of instances) await request(`/executions/${encodeURIComponent(instance.executionId)}/cancel`, {})
  await page.getByRole('button', {name: 'Close view', exact: true}).click()
  await expect(page.getByRole('button', {name: 'Switch to tutor 2', exact: true})).toHaveCount(0)
  await page.getByRole('button', {name: 'Switch to tutor 1', exact: true}).click()
  await page.getByRole('button', {name: 'Close view', exact: true}).click()
  await expect(page.getByRole('button', {name: /^Switch to tutor/})).toHaveCount(0)
  if (app) { await app.close(); app = undefined }
  writeFileSync(join(config.artifacts, 'restart-request'), 'restart')
  await expect.poll(() => existsSync(join(config.artifacts, 'restart-ready')), {timeout: 30000}).toBe(true)
  if (config.executable) {
    app = await _electron.launch({executablePath: config.executable,
      args: [`--user-data-dir=${profile}`, `--client-port=${new URL(config.client).port}`], timeout: 60000})
    page = await app.firstWindow()
    page.on('pageerror', error => errors.push(error.message))
    // Remote credentials deliberately live in sessionStorage. Authenticate
    // again through the ordinary UI; retained work and drafts must survive.
    await page.getByRole('button', {name: 'Connect to a remote machine', exact: true}).click()
    await page.getByRole('textbox', {name: 'Machine address', exact: true}).fill(config.machine)
    await page.getByRole('textbox', {name: 'Access token', exact: true}).fill(config.token)
    await page.getByRole('button', {name: 'Connect', exact: true}).click()
  } else await page.reload()
  await expect(page.getByRole('button', {name: 'Resources', exact: true})).toBeVisible()
  await expect(page.getByRole('button', {name: /^Switch to tutor/})).toHaveCount(0)
  const reopenedComposer = page.getByRole('textbox', {name: 'Message', exact: true})
  const initialCount = (await request('/instances')).items.length
  for (const [index, preview, input, absent] of [[0, 'Tutor message', 'Draft after restart', 'Independent message'],
    [1, 'Independent message', 'Continue second saved work', 'Tutor message']]) {
    await page.getByRole('button', {name: 'Resources', exact: true}).click()
    await page.getByRole('textbox', {name: 'Find saved work', exact: true}).fill(preview)
    await expect(page.getByText(preview, {exact: true})).toBeVisible()
    await page.getByRole('button', {name: 'Open instance of tutor', exact: true}).click()
    await expect(page.getByRole('button', {name: `Switch to tutor ${index + 1}`, exact: true})).toHaveAttribute('aria-current', 'page')
    await expect(page.getByText(`tutor: ${preview}`, {exact: true})).toBeVisible()
    await expect(page.getByText(`tutor: ${absent}`, {exact: true})).toHaveCount(0)
    assert.equal((await request('/instances')).items.length, initialCount)
    const observed = (await request('/instances')).items.find(item => item.id === instances[index].id)
    assert.equal(observed.executionId, instances[index].executionId, 'Opening cannot resume work')
    if (index === 0) await expect(reopenedComposer).toHaveValue(input)
    else await reopenedComposer.fill(input)
    await reopenedComposer.press('Enter')
    await expect(page.getByText(`tutor: ${input}`, {exact: true})).toBeVisible()
    assert.equal((await request('/instances')).items.length, initialCount)
  }
  await page.screenshot({path: join(config.artifacts, 'reopened.png')})
  assert.deepEqual(errors, [])
  writeFileSync(join(config.artifacts, 'report.json'), JSON.stringify({ status: 'passed', delivery: config.executable ? 'installed Windows renderer' : 'exported web renderer',
    scenario: 'Two instances of one installed agent keep independent transcripts and drafts. Closing both views, restarting the backend and desktop, finding saved work and continuing preserve instance identity. The assistant keeps one conversation.', errors }, null, 2))
} catch (error) {
  if (page && !page.isClosed()) {
    await page.screenshot({ path: join(config.artifacts, 'failure.png') }).catch(() => {})
    writeFileSync(join(config.artifacts, 'failure.json'), JSON.stringify({ text: await page.locator('body').innerText(), errors, requests }, null, 2))
  }
  throw error
} finally { await app?.close(); await browser?.close() }
