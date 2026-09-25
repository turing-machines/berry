import { _electron, expect as baseExpect } from '@playwright/test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseEnv } from 'node:util'
import { execFileSync } from 'node:child_process'

if (process.platform !== 'win32') throw new Error('Run installed browser acceptance with Windows Node')
const expect = baseExpect.configure({ timeout: 30000 })
const [executable, environmentFile] = process.argv.slice(2)
const key = parseEnv(readFileSync(environmentFile, 'utf8')).OPENROUTER_API_KEY
if (!key) throw new Error('OPENROUTER_API_KEY is required')
const directory = mkdtempSync(join(tmpdir(), 'berry-browser-desktop-'))
console.log(`Installed browser acceptance: ${directory}`)
const profile = join(directory, 'profile')
let app, page, saved = '', writes = 0, report = { status: 'failed' }
const site = createServer((request, response) => {
  response.setHeader('Content-Type', 'text/html')
  if (request.url.startsWith('/save')) {
    saved = new URL(request.url, 'http://localhost').searchParams.get('note') ?? ''
    writes++
    response.end(`<title>Berry browser verified</title><h1>Saved: ${saved}</h1>`)
  } else response.end(`<!doctype html><title>Berry browser witness</title><style>body{margin:0;font-family:sans-serif}input{position:absolute;left:24px;top:350px;width:240px;height:36px}button{position:absolute;left:24px;top:410px;height:36px}</style><h1>Notebook</h1>
    <canvas width="320" height="240"></canvas>
    <form action="/save"><label>Note<input name="note"></label><button>Save note</button></form>
    <script>const c=document.querySelector('canvas').getContext('2d');c.fillStyle='white';c.fillRect(0,0,320,240);
    for(const [x,y,h,color]of [[30,130,80,'red'],[130,30,180,'blue'],[230,90,120,'green']]){c.fillStyle=color;c.fillRect(x,y,60,h)}</script>`)
})
await new Promise(resolve => site.listen(0, '127.0.0.1', resolve))
const url = `http://127.0.0.1:${site.address().port}`
const connection = () => JSON.parse(readFileSync(join(profile, 'machine/connection.json'), 'utf8'))
const request = async path => {
  const endpoint = connection()
  const response = await fetch(endpoint.url + path, { headers: { authorization: `Bearer ${endpoint.token}` }, signal: AbortSignal.timeout(10000) })
  assert.equal(response.status, 200)
  return response.json()
}
const processes = () => JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
  'ConvertTo-Json -InputObject @(Get-Process chrome -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "C:\\Berry\\resources\\runtime\\browsers\\*" } | Select-Object Id,Path,MainWindowTitle)'], { encoding: 'utf8', timeout: 15000 }))
try {
  const environment = { ...process.env }
  delete environment.OPENROUTER_API_KEY
  app = await _electron.launch({ executablePath: executable, args: [`--user-data-dir=${profile}`], env: environment, timeout: 60000 })
  page = await app.firstWindow()
  page.setDefaultTimeout(30000)
  await page.getByRole('textbox', { name: 'OpenRouter API key', exact: true }).fill(key)
  await page.getByRole('button', { name: 'Start machine', exact: true }).click()
  const composer = page.getByRole('textbox', { name: 'Message', exact: true })
  await expect(composer).toBeEditable()
  const info = await request('/machine')
  await composer.click()
  await page.keyboard.type(`Open ${url} with browser tools. Take a screenshot and identify the tallest bar's color from the image. Fill Note with exactly "Cedar: <color>" using lowercase color, click Save note once and verify the saved page. Report the note and URL. Use browser tools only.`)
  await composer.press('Enter')
  const end = Date.now() + 180000
  let cursor = 0, answer, view
  while (Date.now() < end && !answer) {
    view = await request('/executions/' + encodeURIComponent(info.executionId))
    assert.equal(view.outcome, null, JSON.stringify(view.outcome))
    assert.ok(view.calls.length <= 26, 'Browser acceptance exceeded the call bound')
    const output = await request('/ports/' + encodeURIComponent(info.executionId) + `?after=${cursor}&limit=128`)
    cursor = output.cursor
    answer = output.records.find(record => record.direction === 'output' && record.content?.type === 'response.completed')?.content.response
    if (!answer) await new Promise(resolve => setTimeout(resolve, 200))
  }
  assert.ok(answer, 'Browser task did not complete')
  assert.equal(saved.trim().toLowerCase(), 'cedar: blue')
  assert.equal(writes, 1)
  const calls = view.calls.map(call => ({ target: call.target?.id, outcome: call.outcome?.status }))
  assert.ok(calls.some(call => call.target === 'browser_take_screenshot' && call.outcome === 'completed'))
  assert.ok(calls.some(call => call.target === 'browser_click' && call.outcome === 'completed'))
  assert.ok(!calls.some(call => call.target === 'exec'))
  const nativeProcesses = processes()
  assert.ok(nativeProcesses.length > 0)
  assert.ok(nativeProcesses.every(process => !process.MainWindowTitle), 'The shared browser must not open a separate native window')
  const image = page.getByRole('img', { name: 'Browser page', exact: true })
  await expect(image).toBeVisible()
  await expect(page.getByRole('button', { name: 'Berry browser verified', exact: true })).toBeVisible()
  const browserState = await request('/resources/browser')
  await page.screenshot({ path: join(directory, 'chat.png') })
  await page.getByRole('button', { name: 'Close browser dock', exact: true }).click()
  assert.equal((await request('/resources/browser')).active, browserState.active)
  await expect(image).toHaveCount(0)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
  assert.equal((await request('/resources/browser')).active, browserState.active, 'Hiding chat must retain the shared page')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].show())
  await page.getByRole('button', { name: 'Browser', exact: true }).click()
  await expect(image).toBeVisible()
  const address = page.getByRole('textbox', { name: 'Browser address', exact: true })
  await address.fill(url)
  await address.press('Enter')
  await expect(page.getByRole('button', { name: 'Berry browser witness', exact: true })).toBeVisible()
  const keyboard = page.getByRole('textbox', { name: 'Browser keyboard', exact: true })
  await expect(keyboard).toBeEnabled()
  const bounds = await image.boundingBox()
  await page.mouse.click(bounds.x + 100, bounds.y + 368)
  await page.keyboard.type('Human edit')
  await page.waitForTimeout(500)
  await page.getByRole('button', { name: 'New browser tab', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Close tab 2', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Berry browser witness', exact: true }).click()
  await page.getByRole('button', { name: 'Close tab 2', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Close tab 2', exact: true })).toHaveCount(0)
  await page.screenshot({ path: join(directory, 'human-input.png') })
  await composer.click()
  await page.keyboard.type('I edited the Note field in our browser dock. Read its current value using browser_snapshot and report the exact text. Do not navigate or submit the form.')
  await composer.press('Enter')
  const reopenedDeadline = Date.now() + 90000
  let reopened
  while (Date.now() < reopenedDeadline && !reopened) {
    view = await request('/executions/' + encodeURIComponent(info.executionId))
    assert.equal(view.outcome, null, JSON.stringify(view.outcome))
    assert.ok(view.calls.length <= 36, 'Browser reopening exceeded the call bound')
    const output = await request('/ports/' + encodeURIComponent(info.executionId) + `?after=${cursor}&limit=128`)
    cursor = output.cursor
    reopened = output.records.find(record => record.direction === 'output' && record.content?.type === 'response.completed')?.content.response
    if (!reopened) await new Promise(resolve => setTimeout(resolve, 200))
  }
  assert.ok(reopened, 'Model did not read the human edit from the shared browser')
  assert.match(JSON.stringify(reopened.content), /Human edit/)
  assert.equal(writes, 1)
  await page.screenshot({ path: join(directory, 'shared-browser.png') })
  await app.close()
  app = undefined
  assert.equal(processes().length, 0, 'Quitting must close the owned browser')
  report = { status: 'passed', platform: process.platform, machineId: info.machineId,
    executionId: info.executionId, saved, writes, calls, answer, reopened, nativeProcesses,
    lifecycle: 'packaged headless Chromium, right browser dock, human keyboard input observed by model, tabs, hide retains pages, quit closes browser' }
  console.log('PASS installed Windows browser dock: model image observation, human input, shared tabs and shutdown')
} catch (error) {
  report = { status: 'failed', saved, writes, error: String(error?.stack ?? error).replaceAll(key, '[redacted]') }
  if (page && !page.isClosed()) report.screen = (await page.locator('body').innerText().catch(() => 'Unavailable')).replaceAll(key, '[redacted]')
  console.error(report.error)
  process.exitCode = 1
} finally {
  await app?.close()
  site.closeAllConnections()
  await new Promise(resolve => site.close(resolve))
  writeFileSync(join(directory, 'report.json'), JSON.stringify(report, null, 2) + '\n')
}
