import { _electron, expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseEnv } from 'node:util'

if (process.platform !== 'win32') throw new Error('Run with Windows Node')
const [executable, environmentFile] = process.argv.slice(2)
const key = parseEnv(readFileSync(environmentFile, 'utf8')).OPENROUTER_API_KEY
if (!key) throw new Error('OPENROUTER_API_KEY is required')
const directory = mkdtempSync(join(tmpdir(), 'berry-development-live-')), profile = join(directory, 'profile')
console.log(`Installed development acceptance: ${directory}`)
const environment = { ...process.env, BERRY_SERVER_PORT: '0' }
delete environment.OPENROUTER_API_KEY
let app, page, watchdog, watchdogError, monitoring = false, requests = 0
const errors = []
const launch = async () => {
  app = await _electron.launch({ executablePath: executable, args: [`--user-data-dir=${profile}`], env: environment, timeout: 60000 })
  page = await app.firstWindow()
  page.setDefaultTimeout(30000)
  page.on('pageerror', error => errors.push(error.message))
}
const request = async path => {
  const connection = JSON.parse(readFileSync(join(profile, 'machine/connection.json'), 'utf8'))
  const response = await fetch(connection.url + path, { headers: { authorization: `Bearer ${connection.token}` }, signal: AbortSignal.timeout(10000) })
  assert.equal(response.status, 200)
  return response.json()
}
const completed = async id => {
  const records = []
  let cursor = 0
  do {
    const page = await request(`/ports/${encodeURIComponent(id)}?after=${cursor}&limit=128`)
    records.push(...page.records)
    cursor = page.cursor
    if (!page.more) break
  } while (records.length < 8192)
  return records.filter(record => record.direction === 'output' && record.content?.type === 'response.completed')
}
const answer = async (id, count) => {
  const deadline = Date.now() + 120000
  while (Date.now() < deadline) {
    const execution = await request(`/executions/${encodeURIComponent(id)}`)
    assert.equal(execution.outcome, null, 'Conversation ended before the expected answer')
    const records = await completed(id)
    if (records.length >= count && execution.status === 'idle') return records.at(-1).content.response.content
    await new Promise(resolve => setTimeout(resolve, 300))
  }
  throw new Error('Development answer timed out')
}
const send = async text => {
  const composer = page.getByRole('textbox', { name: 'Message', exact: true })
  await composer.fill(text)
  await composer.press('Enter')
}
const open = async (name, description) => {
  await page.getByRole('button', { name: 'Agents', exact: true }).click()
  const container = description ? page.getByText(description, { exact: true }).locator('..') : page
  await container.getByRole('button', { name: `Open ${name}`, exact: true }).click()
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeEditable({ timeout: 30000 })
  return (await request('/machine')).agents.find(agent => agent.name === name && (!description || agent.description === description))
}
let report = { status: 'failed' }
try {
  await launch()
  await page.getByRole('textbox', { name: 'OpenRouter API key', exact: true }).fill(key)
  await page.getByRole('button', { name: 'Start machine', exact: true }).click()
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeEditable({ timeout: 30000 })
  // Allocate an isolated port once, then retain the endpoint across app restarts
  // as the normal resident host does. Client drafts are scoped by endpoint.
  const connection = JSON.parse(readFileSync(join(profile, 'machine/connection.json'), 'utf8'))
  environment.BERRY_SERVER_PORT = new URL(connection.url).port
  const initial = await request('/machine')
  assert.deepEqual(initial.agents.map(agent => agent.name), ['assistant', 'developer'])
  await expect(page.getByRole('button', { name: 'Switch to assistant', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Switch to developer', exact: true })).toHaveCount(0)
  assert.equal((await request(`/executions/${encodeURIComponent(initial.executionId)}`)).calls.length, 0)
  const developer = await open('developer')
  await expect(page.getByRole('button', { name: 'Switch to developer', exact: true })).toBeVisible()
  assert.equal((await request(`/executions/${encodeURIComponent(developer.executionId)}`)).calls.length, 0)
  const watched = new Set([developer.executionId])
  const checkedCalls = new Set()
  const servedModels = new Set()
  const deadline = Date.now() + 300000
  const monitor = async () => {
    if (!app || !monitoring) return
    try {
      requests = 0
      for (const id of watched) {
        const view = await request(`/executions/${encodeURIComponent(id)}`)
        requests += view.calls.filter(call => call.dispatched && call.target?.id.startsWith('openrouter-')).length
        for (const call of view.calls) if (call.dispatched && call.target?.definition.name === 'generate') {
          assert.equal(call.target.id, 'openrouter-deepseek-flash', 'This acceptance must use DeepSeek V4 Flash')
          if (!checkedCalls.has(call.id)) {
            const args = await request(`/values/${encodeURIComponent(call.args)}`)
            assert.equal(args.body.model, 'deepseek/deepseek-v4-flash')
            checkedCalls.add(call.id)
          }
          if (call.outcome?.content?.metadata?.model) servedModels.add(call.outcome.content.metadata.model)
        }
        for (const call of view.calls) if (call.target?.definition.name === 'start_agent' && call.outcome?.status === 'completed') watched.add(call.outcome.content.executionId)
      }
      if (requests > 40 || Date.now() > deadline) throw new Error('Paid development acceptance allowance exceeded')
      if (monitoring) watchdog = setTimeout(() => { void monitor() }, 500)
    } catch (error) { if (monitoring) { watchdogError = error; await app?.close().catch(() => {}) } }
  }
  monitoring = true
  void monitor()
  await send('Create a conversational agent named note_formatter, description "Note formatter first revision." It must use a JavaScript routine format_note that uppercases the supplied text and prefixes exactly "FIRST: ". The model must call that code and return its result unchanged. No external tools. Build, install, start with input "trial", and inspect the completed answer. Report the observed answer. Do not stop after installation; test it.')
  const firstReport = await answer(developer.executionId, 1)
  assert.match(firstReport, /FIRST: TRIAL/)
  await expect(page.getByText(firstReport, { exact: true })).toBeVisible()
  const first = await open('note_formatter', 'Note formatter first revision.')
  watched.add(first.executionId)
  await send('hello world')
  assert.equal(await answer(first.executionId, 1), 'FIRST: HELLO WORLD')
  await expect(page.getByText('FIRST: HELLO WORLD', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Switch to developer', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Switch to developer', exact: true })).toHaveAttribute('aria-current', 'page')
  await expect(page.getByText(firstReport, { exact: true })).toBeVisible()
  await send('Revise note_formatter to prefix "SECOND: " instead, retaining the uppercase JavaScript transformation and conversation interface. Keep the same agent name and use description "Note formatter second revision." Build a new installation and test with "trial". Inspect its answer before reporting. Preserve the previous installation.')
  const secondReport = await answer(developer.executionId, 2)
  assert.match(secondReport, /SECOND: TRIAL/)
  const second = await open('note_formatter', 'Note formatter second revision.')
  assert.notEqual(first.id, second.id)
  watched.add(second.executionId)
  await send('another note')
  assert.equal(await answer(second.executionId, 1), 'SECOND: ANOTHER NOTE')
  await expect(page.getByText('SECOND: ANOTHER NOTE', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: /^Switch to / })).toHaveCount(4)
  await page.getByRole('button', { name: 'Switch to note_formatter 1', exact: true }).click()
  await expect(page.getByText('FIRST: HELLO WORLD', { exact: true })).toBeVisible()
  await expect(page.getByText('SECOND: ANOTHER NOTE', { exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Switch to note_formatter 2', exact: true }).click()
  await expect(page.getByText('SECOND: ANOTHER NOTE', { exact: true })).toBeVisible()
  await page.screenshot({ path: join(directory, 'created-agent.png') })
  const view = await request(`/executions/${encodeURIComponent(developer.executionId)}`)
  const installations = view.calls.filter(call => call.target?.definition.name === 'prepare_agent' && call.outcome?.status === 'completed')
  assert.equal(new Set(installations.map(call => call.outcome.content.root)).size, 2)
  assert.ok(view.calls.filter(call => call.target?.definition.name === 'inspect_agent' && call.outcome?.content?.output?.type === 'response.completed').length >= 2)
  await page.getByRole('button', { name: 'Switch to developer', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Switch to developer', exact: true })).toHaveAttribute('aria-current', 'page')
  await expect(page.getByText(secondReport, { exact: true })).toBeVisible()
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Continue later')
  monitoring = false
  clearTimeout(watchdog)
  assert.equal(watchdogError, undefined)
  const before = await request('/machine')
  await app.close(); app = undefined
  await launch()
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue('Continue later', { timeout: 30000 })
  await expect(page.getByRole('button', { name: /^Switch to / })).toHaveCount(4)
  await expect(page.getByRole('button', { name: 'Switch to developer', exact: true })).toHaveAttribute('aria-current', 'page')
  const after = await request('/machine')
  assert.equal(after.machineId, before.machineId)
  assert.equal(after.revision, before.revision)
  assert.equal(after.agents.find(agent => agent.name === 'developer').executionId, developer.executionId)
  await expect(page.getByText(firstReport, { exact: true })).toBeVisible()
  await expect(page.getByText(secondReport, { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Agents', exact: true }).click()
  await expect(page.getByText('Note formatter first revision.', { exact: true })).toBeVisible()
  await expect(page.getByText('Note formatter second revision.', { exact: true })).toBeVisible()
  await page.screenshot({ path: join(directory, 'agents-after-restart.png') })
  assert.deepEqual(errors, [])
  report = { status: 'passed', machineId: before.machineId, requests, requestedModel: 'deepseek/deepseek-v4-flash', servedModels: [...servedModels], developer: developer.id, first: first.id, second: second.id,
    firstReport, secondReport, recovery: 'Same machine, revision, developer conversation and draft; no inference on restart', errors }
} catch (error) {
  report = { ...report, requests, error: watchdogError?.message ?? (error instanceof Error ? error.message : String(error)), errors }
  if (page && !page.isClosed()) {
    await page.screenshot({ path: join(directory, 'failure.png') }).catch(() => {})
    writeFileSync(join(directory, 'failure.txt'), await page.locator('body').innerText().catch(() => 'Unavailable'))
  }
  process.exitCode = 1
} finally {
  monitoring = false
  clearTimeout(watchdog)
  await app?.close().catch(() => {})
  writeFileSync(join(directory, 'report.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report))
}
