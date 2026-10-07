import { _electron, expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, existsSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseEnv } from 'node:util'
import { spawn } from 'node:child_process'

if (process.platform !== 'win32') throw new Error('Run this acceptance with Windows Node')
const [executable, environmentFile, chart] = process.argv.slice(2)
const key = parseEnv(readFileSync(environmentFile, 'utf8')).OPENROUTER_API_KEY
if (!key) throw new Error('OPENROUTER_API_KEY is required')
const directory = mkdtempSync(join(tmpdir(), 'berry-desktop-live-'))
console.log(`Installed Windows acceptance: ${directory}`)
const profile = join(directory, 'profile')
const environment = { ...process.env }
delete environment.OPENROUTER_API_KEY
let app
const errors = []
const launch = async () => {
  app = await _electron.launch({ executablePath: executable, args: [`--user-data-dir=${profile}`], env: environment, timeout: 60000 })
  const page = await app.firstWindow()
  page.setDefaultTimeout(30000)
  page.on('pageerror', error => errors.push(error.message))
  return page
}
const endpoint = () => JSON.parse(readFileSync(join(profile, 'machine/connection.json'), 'utf8'))
const request = async path => {
  const connection = endpoint()
  const response = await fetch(connection.url + path, { headers: { authorization: `Bearer ${connection.token}` }, signal: AbortSignal.timeout(10000) })
  assert.equal(response.status, 200)
  return response.json()
}
const answers = async (id, count) => {
  const end = Date.now() + 120000
  while (Date.now() < end) {
    const view = await request('/executions/' + encodeURIComponent(id))
    assert.equal(view.outcome, null, 'Conversation must remain open')
    assert.ok(view.calls.length <= 12, 'Paid acceptance call bound exceeded')
    const page = await request('/ports/' + encodeURIComponent(id) + '?limit=128')
    const completed = page.records.filter(record => record.direction === 'output' && record.content?.type === 'response.completed')
    if (completed.length >= count) return completed
    await new Promise(done => setTimeout(done, 200))
  }
  throw new Error('Paid desktop answer timed out')
}
try {
  let page = await launch()
  await page.getByRole('textbox', { name: 'OpenRouter API key', exact: true }).fill(key)
  await page.getByRole('button', { name: 'Start machine', exact: true }).click()
  const composer = page.getByRole('textbox', { name: 'Message', exact: true })
  await expect(composer).toBeEditable()
  await expect(page.getByRole('menuitem', { name: 'New conversation', exact: true })).toHaveCount(0)
  assert.ok(existsSync(join(profile, 'credentials.bin')))
  assert.ok(!readFileSync(join(profile, 'credentials.bin')).includes(Buffer.from(key)))
  const info = await request('/machine'), pid = endpoint().pid
  await composer.click()
  await page.keyboard.type('Remember that our project is named Cedar. Reply only with its name. Do not use tools yet.')
  await composer.press('Enter')
  const first = await answers(info.executionId, 1)
  assert.match(first[0].content.response.content, /Cedar/i)
  const previousId = info.executionId
  const connection = endpoint()
  await fetch(connection.url + '/executions/' + encodeURIComponent(previousId) + '/cancel', {
    method: 'POST', headers: { authorization: `Bearer ${connection.token}`, 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(10000),
  })
  await expect(page.getByText('Response stopped. You can continue here.', { exact: true })).toBeVisible()
  await expect(composer).toBeEditable()
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Attach files', exact: true }).click()
  await (await chooser).setFiles(chart)
  await expect(page.getByRole('button', { name: 'Remove chart.png', exact: true })).toBeVisible()
  await composer.click()
  await page.keyboard.type('On this Windows computer, identify the tallest bar in the image. Use exec with command node and arguments ["-p", "process.platform"] to verify the native OS. Write native.txt with exactly "<project name>: <bar color>: <platform>" using the project from our conversation, then read it back to verify. Report the result.')
  await composer.press('Enter')
  await expect.poll(async () => (await request('/machine')).executionId).not.toBe(previousId)
  info.executionId = (await request('/machine')).executionId
  assert.equal((await request('/executions/' + encodeURIComponent(info.executionId))).previousExecutionId, previousId)
  const completed = [...first, ...await answers(info.executionId, 1)]
  const content = readFileSync(join(profile, 'machine/workspace/native.txt'), 'utf8').trim()
  assert.equal(content.toLowerCase(), 'cedar: blue: win32')
  await expect(page.getByText(/Cedar: blue: win32/).first()).toBeVisible()
  await expect(page.getByText(first[0].content.response.content, { exact: true })).toHaveCount(1)
  await page.screenshot({ path: join(directory, 'installed-windows.png') })
  assert.equal(await app.evaluate(({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows()[0]; window.close(); return window.isVisible() }), false)
  assert.equal((await request('/machine')).machineId, info.machineId)
  assert.equal(endpoint().pid, pid)
  const second = spawn(executable, [`--user-data-dir=${profile}`], { env: environment, stdio: 'ignore', timeout: 30000 })
  assert.equal(await new Promise((done, fail) => { second.once('exit', done); second.once('error', fail) }), 0)
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible())).toBe(true)
  assert.equal(endpoint().pid, pid)
  const before = await request('/executions/' + encodeURIComponent(info.executionId))
  await app.close()
  app = undefined
  assert.equal(existsSync(join(profile, 'machine/connection.json')), false)
  page = await launch()
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeEditable()
  assert.equal((await request('/machine')).executionId, info.executionId)
  const after = await request('/executions/' + encodeURIComponent(info.executionId))
  assert.deepEqual(after.calls, before.calls)
  await expect(page.getByText(/Cedar: blue: win32/).first()).toBeVisible()
  await expect(page.getByText(first[0].content.response.content, { exact: true })).toHaveCount(1)
  assert.deepEqual(errors, [])
  writeFileSync(join(directory, 'report.json'), JSON.stringify({ status: 'passed', machineId: info.machineId,
    executionId: info.executionId, calls: after.calls.length, answers: completed.map(record => record.content.response.content), nativeFile: content,
    lifecycle: 'native Windows backend, keyboard input, retained conversation after cancellation, encrypted setup, hide-to-tray, second launch reuse, graceful quit, durable reopen without inference' }, null, 2))
  console.log('PASS installed Windows desktop: real text/image inference, native exec and file tools, tray lifetime and restart')
} catch (error) {
  console.error(String(error?.stack ?? error).replaceAll(key, '[redacted]'))
  process.exitCode = 1
} finally { await app?.close() }
