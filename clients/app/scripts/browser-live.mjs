import { _electron, expect as baseExpect } from '@playwright/test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseEnv } from 'node:util'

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
const guests = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].contentView.children
  .filter(view => view.webContents && view.webContents !== BrowserWindow.getAllWindows()[0].webContents)
  .map(view => ({ id: view.webContents.id, url: view.webContents.getURL(), visible: view.getVisible(), bounds: view.getBounds(), preferences: view.webContents.getLastWebPreferences() })))
const native = (operation, argument) => app.evaluate(async ({ BrowserWindow }, { operation, argument }) => {
  const window = BrowserWindow.getAllWindows()[0]
  const view = window.contentView.children.find(view => view.webContents && view.webContents !== window.webContents && view.getVisible())
  if (!view) throw new Error('No visible embedded browser')
  const guest = view.webContents
  if (operation === 'read') return guest.executeJavaScript(argument)
  if (operation === 'focus') {
    guest.focus()
    guest.sendInputEvent({ type: 'mouseDown', x: 100, y: 368, button: 'left', clickCount: 1 })
    guest.sendInputEvent({ type: 'mouseUp', x: 100, y: 368, button: 'left', clickCount: 1 })
  }
  if (operation === 'type') await guest.insertText(argument)
  if (operation === 'capture') return (await guest.capturePage()).toPNG().toString('base64')
}, { operation, argument })
try {
  const environment = { ...process.env }
  delete environment.OPENROUTER_API_KEY
  app = await _electron.launch({ executablePath: executable, args: [`--user-data-dir=${profile}`], env: environment, timeout: 60000 })
  page = await app.firstWindow()
  // Capture backend diagnostics for this isolated acceptance process. Provider
  // keys are redacted when the report is written.
  await app.evaluate(() => {
    globalThis.browserAcceptanceErrors = []
    const childProcess = process.getBuiltinModule('node:child_process'), fork = childProcess.fork
    childProcess.fork = (...args) => {
      const child = fork(...args)
      globalThis.browserAcceptanceChild = child
      child.stderr?.on('data', bytes => { if (globalThis.browserAcceptanceErrors.length < 20) globalThis.browserAcceptanceErrors.push(bytes.toString()) })
      return child
    }
    process.getBuiltinModule('node:module').syncBuiltinESMExports()
  })
  page.setDefaultTimeout(30000)
  await page.getByRole('textbox', { name: 'OpenRouter API key', exact: true }).fill(key)
  await page.getByRole('button', { name: 'Start machine', exact: true }).click()
  const composer = page.getByRole('textbox', { name: 'Message', exact: true })
  await expect(composer).toBeEditable()
  const info = await request('/machine')
  await page.getByRole('button', { name: 'Browser', exact: true }).click()
  const initialAddress = page.getByRole('textbox', { name: 'Browser address', exact: true })
  await initialAddress.fill(url)
  await initialAddress.press('Enter')
  await expect(page.getByRole('button', { name: 'Berry browser witness', exact: true })).toBeVisible()
  await expect.poll(() => native('read', 'document.querySelector("input")?.value')).toBe('')
  await native('focus')
  await expect.poll(() => native('read', 'document.activeElement?.getAttribute("name")')).toBe('note')
  await native('type', 'Native input first')
  assert.equal(await native('read', 'document.querySelector("input").value'), 'Native input first')
  await page.getByRole('button', { name: 'Close browser dock', exact: true }).click()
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
  assert.ok(calls.some(call => call.target === "browser.take_screenshot" && call.outcome === 'completed'))
  assert.ok(calls.some(call => call.target === "browser.click" && call.outcome === 'completed'))
  assert.ok(!calls.some(call => call.target === "computer.exec"))
  const embedded = page.getByTestId('embedded-browser')
  await expect(embedded).toBeVisible()
  await expect(page.getByRole('img', { name: 'Browser page', exact: true })).toHaveCount(0)
  await expect.poll(async () => (await guests()).filter(guest => guest.visible).length).toBe(1)
  const nativeGuests = await guests()
  assert.equal(nativeGuests.length, 1)
  assert.equal(nativeGuests[0].preferences.nodeIntegration, false)
  assert.equal(nativeGuests[0].preferences.contextIsolation, true)
  assert.equal(nativeGuests[0].preferences.sandbox, true)
  assert.ok(!nativeGuests[0].preferences.preload)
  assert.equal(await native('read', 'typeof window.berry + ":" + typeof require'), 'undefined:undefined')
  await expect(page.getByRole('button', { name: 'Berry browser verified', exact: true })).toBeVisible()
  const browserState = await request('/resources/browser')
  assert.equal(browserState.embedded, true)
  writeFileSync(join(directory, 'native-page.png'), Buffer.from(await native('capture'), 'base64'))
  await page.screenshot({ path: join(directory, 'chat.png') })
  await page.getByRole('button', { name: 'Close browser dock', exact: true }).click()
  assert.equal((await request('/resources/browser')).active, browserState.active)
  await expect(embedded).toHaveCount(0)
  await expect.poll(async () => (await guests()).filter(guest => guest.visible).length).toBe(0)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
  assert.equal((await request('/resources/browser')).active, browserState.active, 'Hiding chat must retain the shared page')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].show())
  await page.getByRole('button', { name: 'Browser', exact: true }).click()
  await expect(embedded).toBeVisible()
  const address = page.getByRole('textbox', { name: 'Browser address', exact: true })
  await address.fill(url)
  await address.press('Enter')
  await expect(page.getByRole('button', { name: 'Berry browser witness', exact: true })).toBeVisible()
  await expect.poll(() => native('read', 'document.querySelector("input")?.value')).toBe('')
  await native('focus')
  await expect.poll(() => native('read', 'document.activeElement?.getAttribute("name")')).toBe('note')
  await native('type', 'Human edit')
  await expect.poll(() => native('read', 'document.querySelector("input").value')).toBe('Human edit')
  await page.getByRole('button', { name: 'New browser tab', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Close tab 2', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Berry browser witness', exact: true }).click()
  await page.getByRole('button', { name: 'Close tab 2', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Close tab 2', exact: true })).toHaveCount(0)
  assert.equal(await native('read', 'document.querySelector("input").value'), 'Human edit')
  const originalSize = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getSize())
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(520, 740))
  await expect.poll(async () => {
    const rect = await embedded.boundingBox(), current = (await guests()).find(guest => guest.visible)
    return !!rect && !!current && Math.abs(rect.width - current.bounds.width) <= 1 && Math.abs(rect.x - current.bounds.x) <= 1
  }).toBe(true)
  await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(...size), originalSize)
  await page.screenshot({ path: join(directory, 'human-input.png') })
  await composer.click()
  await page.keyboard.type("I edited the Note field in our browser dock. Read its current value using browser.snapshot and report the exact text. Do not navigate or submit the form.")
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
  const nativeWindow = await app.evaluate(async ({ BrowserWindow, desktopCapturer }) => {
    const window = BrowserWindow.getAllWindows()[0]
    window.show(); window.focus()
    const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 1920, height: 1440 } })
    const source = sources.find(source => source.id === window.getMediaSourceId())
    if (!source || source.thumbnail.isEmpty()) throw new Error('Native window capture is unavailable')
    return source.thumbnail.toPNG().toString('base64')
  })
  writeFileSync(join(directory, 'native-window.png'), Buffer.from(nativeWindow, 'base64'))
  const oldGuest = (await guests())[0].id
  await app.evaluate(() => new Promise(resolve => {
    const child = globalThis.browserAcceptanceChild
    child.once('exit', resolve)
    child.kill('SIGKILL')
  }))
  await page.reload()
  await expect(composer).toBeEditable()
  await expect(page.getByRole('button', { name: 'Berry browser witness', exact: true })).toBeVisible()
  assert.equal((await request('/machine')).machineId, info.machineId)
  assert.equal((await guests())[0].id, oldGuest, 'Backend restart must reconnect to the same native guest')
  assert.equal(await native('read', 'document.querySelector("input").value'), 'Human edit')
  await page.getByRole('button', { name: 'New browser tab', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Close tab 2', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Berry browser witness', exact: true }).click()
  assert.equal(await native('read', 'document.querySelector("input").value'), 'Human edit')
  assert.equal(writes, 1)
  await app.close()
  app = undefined
  report = { status: 'passed', platform: process.platform, machineId: info.machineId,
    executionId: info.executionId, saved, writes, calls, answer, reopened, nativeGuests,
    lifecycle: 'native WebContentsView, isolated guest, direct native input observed by model, shared tabs, narrow geometry, hide and backend restart retain pages, quit closes browser' }
  console.log('PASS installed Windows embedded browser: model image observation, native input, guest isolation, shared tabs and shutdown')
} catch (error) {
  report = { status: 'failed', saved, writes, error: String(error?.stack ?? error).replaceAll(key, '[redacted]') }
  if (app) report.backend = (await app.evaluate(() => globalThis.browserAcceptanceErrors).catch(() => [])).map(text => text.replaceAll(key, '[redacted]'))
  if (page && !page.isClosed()) report.screen = (await page.locator('body').innerText().catch(() => 'Unavailable')).replaceAll(key, '[redacted]')
  console.error(report.error)
  process.exitCode = 1
} finally {
  await app?.close()
  site.closeAllConnections()
  await new Promise(resolve => site.close(resolve))
  writeFileSync(join(directory, 'report.json'), JSON.stringify(report, null, 2) + '\n')
}
