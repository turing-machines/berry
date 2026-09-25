import { _electron, expect as baseExpect } from '@playwright/test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseEnv } from 'node:util'

if (process.platform !== 'win32') throw new Error('Run installed reset acceptance with Windows Node')
const expect = baseExpect.configure({ timeout: 30000 })
const [executable, environmentFile] = process.argv.slice(2)
const key = parseEnv(readFileSync(environmentFile, 'utf8')).OPENROUTER_API_KEY
if (!key) throw new Error('OPENROUTER_API_KEY is required')
const directory = mkdtempSync(join(tmpdir(), 'berry-reset-desktop-')), profile = join(directory, 'profile')
console.log(`Installed reset acceptance: ${directory}`)
const site = createServer((_request, response) => {
  response.setHeader('content-type', 'text/html')
  response.setHeader('set-cookie', 'reset-witness=keep; Max-Age=3600; Path=/')
  response.end('<title>Reset browser witness</title><h1>Signed in</h1><input aria-label="Native input"><div style="height:2000px">Scrollable page</div>')
})
await new Promise(resolve => site.listen(0, '127.0.0.1', resolve))
const siteURL = `http://127.0.0.1:${site.address().port}`
let app, page, report = { status: 'failed' }
const request = async (path, body) => {
  const connection = JSON.parse(readFileSync(join(profile, 'machine/connection.json'), 'utf8'))
  return fetch(connection.url + path, { method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${connection.token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(10000) })
}
const info = async () => (await request('/machine')).json()
const guests = () => app.evaluate(({ BrowserWindow }) => {
  const window = BrowserWindow.getAllWindows()[0]
  return window.contentView.children.filter(view => view.webContents && view.webContents !== window.webContents)
    .map(view => ({ id: view.webContents.id, visible: view.getVisible(), bounds: view.getBounds() }))
})
try {
  const environment = { ...process.env, BERRY_SERVER_PORT: '0' }
  delete environment.OPENROUTER_API_KEY
  app = await _electron.launch({ executablePath: executable, args: [`--user-data-dir=${profile}`], env: environment, timeout: 60000 })
  page = await app.firstWindow()
  page.setDefaultTimeout(30000)
  await page.getByRole('textbox', { name: 'OpenRouter API key', exact: true }).fill(key)
  await page.getByRole('button', { name: 'Start machine', exact: true }).click()
  const composer = page.getByRole('textbox', { name: 'Message', exact: true })
  await expect(composer).toBeEditable()
  const initial = await info()
  assert.equal(initial.resettable, true)
  const credentials = readFileSync(join(profile, 'credentials.bin'))
  const marker = 'private-reset-witness-932178'
  await composer.fill(`Remember ${marker}. Reply with exactly READY.`)
  await composer.press('Enter')
  await expect.poll(async () => {
    const view = await (await request('/executions/' + encodeURIComponent(initial.executionId))).json()
    return view.calls.some(call => call.outcome?.status === 'completed') && !view.calls.some(call => !call.outcome)
  }, { timeout: 90000 }).toBe(true)
  await expect(page.getByText('READY', { exact: true })).toBeVisible()
  writeFileSync(join(profile, 'machine/workspace/private.txt'), marker)
  writeFileSync(join(directory, 'outside.txt'), 'keep original')
  await page.getByRole('button', { name: 'Browser', exact: true }).click()
  await page.getByRole('textbox', { name: 'Browser address', exact: true }).fill(siteURL)
  await page.getByRole('textbox', { name: 'Browser address', exact: true }).press('Enter')
  await expect(page.getByRole('button', { name: 'Reset browser witness', exact: true })).toBeVisible()
  const originalGuest = (await guests()).find(view => view.visible)
  assert.ok(originalGuest)
  const splitter = page.getByRole('separator', { name: 'Resize dock' })
  const before = Number(await splitter.getAttribute('aria-valuenow'))
  const bounds = await splitter.boundingBox()
  await page.mouse.move(bounds.x + 4, bounds.y + 150)
  await page.mouse.down()
  await expect.poll(async () => (await guests()).filter(view => view.visible).length).toBe(0)
  await page.mouse.move(bounds.x - 90, bounds.y + 150, { steps: 12 })
  await page.mouse.up()
  await expect.poll(async () => Number(await splitter.getAttribute('aria-valuenow'))).toBeGreaterThan(before + 70)
  await expect.poll(async () => (await guests()).find(view => view.id === originalGuest.id)?.visible).toBe(true)
  assert.ok((await guests()).find(view => view.id === originalGuest.id).bounds.width > originalGuest.bounds.width + 60)
  await splitter.focus()
  await page.keyboard.press('Home')
  await expect(splitter).toHaveAttribute('aria-valuenow', '280')
  await page.keyboard.press('ArrowLeft')
  await expect(splitter).toHaveAttribute('aria-valuenow', '304')
  await page.getByRole('button', { name: 'Close browser dock', exact: true }).click()
  await composer.fill('Private unsent draft')
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('button', { name: 'Dark', exact: true }).click()
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe('dark')
  await page.getByRole('button', { name: 'Reset machine', exact: true }).click()
  await page.getByRole('button', { name: 'Cancel reset', exact: true }).click()
  assert.equal((await info()).generation, initial.generation)
  assert.equal(readFileSync(join(profile, 'machine/workspace/private.txt'), 'utf8'), marker)
  await page.getByRole('button', { name: 'Reset machine', exact: true }).click()
  await page.screenshot({ path: join(directory, 'confirmation.png') })
  await page.getByRole('button', { name: 'Erase and restart', exact: true }).click()
  await expect(composer).toBeEditable({ timeout: 60000 })
  await expect(composer).toHaveValue('')
  await expect(page.getByText('Ask Berry a question or bring a file to work on.', { exact: true })).toBeVisible()
  const fresh = await info()
  assert.equal(fresh.machineId, initial.machineId)
  assert.ok(fresh.generation > initial.generation)
  assert.notEqual(fresh.executionId, initial.executionId)
  assert.deepEqual(readdirSync(join(profile, 'machine/workspace'), { recursive: true, withFileTypes: true })
    .filter(entry => !entry.isDirectory()).map(entry => entry.name), [], 'Fresh component directories may exist, but prior workspace files must not')
  assert.equal(existsSync(join(profile, 'machine/reset-pending.json')), false)
  assert.equal(readFileSync(join(directory, 'outside.txt'), 'utf8'), 'keep original')
  assert.deepEqual(readFileSync(join(profile, 'credentials.bin')), credentials)
  assert.equal(readFileSync(join(profile, 'machine/machine.sqlite')).includes(Buffer.from(marker)), false)
  assert.equal((await guests()).length, 0)
  const cookies = await app.evaluate(async ({ session }, path) => session.fromPath(path).cookies.get({ name: 'reset-witness' }), join(profile, 'browser'))
  assert.equal(cookies[0]?.value, 'keep')
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme), 'dark')
  assert.equal((await request('/reset', { generation: initial.generation })).status, 409)
  await page.getByRole('button', { name: 'Browser', exact: true }).click()
  await expect(splitter).toHaveAttribute('aria-valuenow', '304')
  await page.getByRole('textbox', { name: 'Browser address', exact: true }).fill(siteURL)
  await page.getByRole('textbox', { name: 'Browser address', exact: true }).press('Enter')
  await expect(page.getByRole('button', { name: 'Reset browser witness', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Close browser dock', exact: true }).click()
  await composer.fill('What is 17 + 24? Reply with the number only.')
  await composer.press('Enter')
  await expect(page.getByText('41', { exact: true })).toBeVisible({ timeout: 90000 })
  await page.screenshot({ path: join(directory, 'fresh-machine.png') })
  await page.reload()
  await expect(page.getByText('41', { exact: true })).toBeVisible()
  assert.equal((await info()).generation, fresh.generation)
  report = { status: 'passed', identityRetained: true, generationAdvanced: true, workspaceErased: true,
    credentialsRetained: true, browserCookiesRetained: true, oldHistoryErased: true, staleResetRejected: true,
    splitter: 'native guest, mouse and keyboard', realModelBeforeAndAfter: true }
} catch (error) {
  report.error = String(error).split(key).join('[redacted]')
  if (page) await page.screenshot({ path: join(directory, 'failure.png') }).catch(() => {})
  throw error
} finally {
  writeFileSync(join(directory, 'report.json'), JSON.stringify(report, null, 2))
  await app?.close()
  await new Promise(resolve => site.close(resolve))
}
