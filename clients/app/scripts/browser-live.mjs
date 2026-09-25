import { _electron, expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseEnv } from 'node:util'
import { execFileSync } from 'node:child_process'

if (process.platform !== 'win32') throw new Error('Run installed browser acceptance with Windows Node')
const [executable, environmentFile] = process.argv.slice(2)
const key = parseEnv(readFileSync(environmentFile, 'utf8')).OPENROUTER_API_KEY
if (!key) throw new Error('OPENROUTER_API_KEY is required')
const directory = mkdtempSync(join(tmpdir(), 'berry-browser-desktop-'))
console.log(`Installed browser acceptance: ${directory}`)
const profile = join(directory, 'profile')
let app, saved = '', writes = 0, report = { status: 'failed' }
const site = createServer((request, response) => {
  response.setHeader('Content-Type', 'text/html')
  if (request.url.startsWith('/save')) {
    saved = new URL(request.url, 'http://localhost').searchParams.get('note') ?? ''
    writes++
    response.end(`<title>Berry browser verified</title><h1>Saved: ${saved}</h1>`)
  } else response.end(`<!doctype html><title>Berry browser witness</title><h1>Notebook</h1>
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
const windows = () => JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
  'ConvertTo-Json -InputObject @(Get-Process chrome -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -like "Berry browser*" } | Select-Object Id,Path,MainWindowTitle)'], { encoding: 'utf8', timeout: 15000 }))
try {
  const environment = { ...process.env }
  delete environment.OPENROUTER_API_KEY
  app = await _electron.launch({ executablePath: executable, args: [`--user-data-dir=${profile}`], env: environment, timeout: 60000 })
  const page = await app.firstWindow()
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
  const nativeWindows = windows()
  assert.equal(nativeWindows.length, 1)
  assert.match(nativeWindows[0].Path, /Berry\\resources\\runtime\\browsers\\/)
  await page.screenshot({ path: join(directory, 'chat.png') })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
  assert.equal(windows()[0].Id, nativeWindows[0].Id, 'Hiding chat must retain the shared browser')
  // Close the real native window as a person would, then use the same adapter again.
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `(Get-Process -Id ${nativeWindows[0].Id}).CloseMainWindow() | Out-Null`], { timeout: 15000 })
  await expect.poll(() => windows().length).toBe(0)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].show())
  await composer.click()
  await page.keyboard.type(`The browser window was closed manually. Open ${url} again and read its title using a fresh browser_snapshot. Do not submit the form again.`)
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
  assert.ok(reopened, 'Browser did not reopen after manual close')
  assert.equal(writes, 1)
  assert.equal(windows().length, 1)
  await app.close()
  app = undefined
  assert.equal(windows().length, 0, 'Quitting must close the owned browser')
  report = { status: 'passed', platform: process.platform, machineId: info.machineId,
    executionId: info.executionId, saved, writes, calls, answer, reopened, nativeWindows,
    lifecycle: 'packaged native Chromium, shared visible page, hide retains browser, manual close then reopen, quit closes browser' }
  console.log('PASS installed Windows browser: real image observation, form submission, native window and shutdown')
} catch (error) {
  report = { status: 'failed', saved, writes, error: String(error?.stack ?? error).replaceAll(key, '[redacted]') }
  console.error(report.error)
  process.exitCode = 1
} finally {
  await app?.close()
  site.closeAllConnections()
  await new Promise(resolve => site.close(resolve))
  writeFileSync(join(directory, 'report.json'), JSON.stringify(report, null, 2) + '\n')
}
