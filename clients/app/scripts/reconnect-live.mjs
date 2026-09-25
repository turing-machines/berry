import { _electron, expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseEnv } from 'node:util'

if (process.platform !== 'win32') throw new Error('Run this acceptance with Windows Node')
const [executable, environmentFile] = process.argv.slice(2)
const key = parseEnv(readFileSync(environmentFile, 'utf8')).OPENROUTER_API_KEY
if (!key) throw new Error('OPENROUTER_API_KEY is required for local setup; this check performs no inference')
const directory = mkdtempSync(join(tmpdir(), 'berry-reconnect-live-'))
console.log(`Installed reconnect acceptance: ${directory}`)
const profile = join(directory, 'profile')
const environment = { ...process.env, BERRY_SERVER_PORT: '0' }
delete environment.OPENROUTER_API_KEY
let app
try {
  app = await _electron.launch({ executablePath: executable, args: [`--user-data-dir=${profile}`], env: environment, timeout: 60000 })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.getByRole('textbox', { name: 'OpenRouter API key', exact: true }).fill(key)
  await page.getByRole('button', { name: 'Start machine', exact: true }).click()
  const composer = page.getByRole('textbox', { name: 'Message', exact: true })
  await expect(composer).toBeEditable()
  await composer.fill('Keep this draft through sleep')
  const connection = JSON.parse(readFileSync(join(profile, 'machine/connection.json'), 'utf8'))
  const request = async path => {
    const response = await fetch(connection.url + path, { headers: { authorization: `Bearer ${connection.token}` }, signal: AbortSignal.timeout(5000) })
    assert.equal(response.status, 200)
    return response.json()
  }
  const before = await request('/machine')
  let unavailable = true, attempts = 0
  await page.route(connection.url + '/ports/**/events*', route => {
    attempts++
    return unavailable ? route.abort('internetdisconnected') : route.continue()
  })
  await app.evaluate(({ powerMonitor }) => { powerMonitor.emit('resume') })
  await expect.poll(() => attempts, { timeout: 10000 }).toBe(4)
  assert.equal((await request('/machine')).machineId, before.machineId, 'The native backend stays reachable throughout the renderer outage')
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Reconnect', exact: true })).toHaveCount(0)
  await expect(composer).toHaveValue('Keep this draft through sleep')
  unavailable = false
  await app.evaluate(({ powerMonitor }) => { powerMonitor.emit('resume') })
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled({ timeout: 2000 })
  assert.equal(attempts, 5, 'Native resume bypasses the pending retry delay')
  // A quiet stream can remain apparently open across sleep. Resume must replace
  // it even when no transport error reached the renderer.
  await app.evaluate(({ powerMonitor }) => { powerMonitor.emit('resume') })
  await expect.poll(() => attempts).toBe(6)
  await expect(composer).toHaveValue('Keep this draft through sleep')
  await expect(page.getByRole('alert')).toHaveCount(0)
  const after = await request('/machine')
  assert.equal(after.executionId, before.executionId)
  assert.equal(JSON.parse(readFileSync(join(profile, 'machine/connection.json'), 'utf8')).pid, connection.pid)
  assert.equal((await request('/executions/' + encodeURIComponent(after.executionId))).calls.length, 0)
  assert.deepEqual(errors, [])
  await page.screenshot({ path: join(directory, 'recovered.png') })
  writeFileSync(join(directory, 'report.json'), JSON.stringify({ status: 'passed', attempts, machineId: before.machineId,
    executionId: after.executionId, backendPid: connection.pid, calls: 0, errors,
    scenario: 'Injected renderer connection failures and native resume events; actual lid closure was not simulated.' }, null, 2))
  console.log('PASS installed Windows reconnect: automatic retries, native resume, retained draft, same healthy backend, no inference')
} catch (error) {
  console.error(String(error?.stack ?? error).replaceAll(key, '[redacted]'))
  process.exitCode = 1
} finally { await app?.close() }
