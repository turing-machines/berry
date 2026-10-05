import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {mkdtempSync, mkdirSync, linkSync, symlinkSync, readdirSync, readFileSync, writeFileSync, existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname, join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {setTimeout as delay} from 'node:timers/promises'
import {PlaywrightBrowserResource} from '../../../components/browser/resource.ts'
import {chromium} from 'playwright-core'

if (process.platform !== 'win32' || !process.argv[2]) throw Error('Supply the installed Windows executable using native Node')
const directory = mkdtempSync(join(tmpdir(), 'berry-browser-background-'))
console.log(directory)
const installed = dirname(resolve(process.argv[2])), root = fileURLToPath(new URL('../../../', import.meta.url))
// A disposable host uses the installed Electron binaries without rebuilding,
// changing the installation or opening the user's profile. NTFS links avoid
// copying the runtime; no linked file is modified by this witness.
for (const entry of readdirSync(installed, {withFileTypes: true})) {
  if (entry.name === 'resources' || entry.name.startsWith('.')) continue
  if (entry.isDirectory()) symlinkSync(join(installed, entry.name), join(directory, entry.name), 'junction')
  else linkSync(join(installed, entry.name), join(directory, entry.name))
}
mkdirSync(join(directory, 'resources/app'), {recursive: true})
writeFileSync(join(directory, 'resources/app/package.json'), JSON.stringify({name: 'berry-browser-test', version: '1.0.0',
  type: 'module', main: 'main.cjs'}))
writeFileSync(join(directory, 'resources/app/main.cjs'), `
const {writeFileSync} = require('node:fs');
const {join} = require('node:path');
const failure = error => {writeFileSync(join(process.env.BERRY_BROWSER_TEST_DIRECTORY, 'error.txt'), String(error.stack || error)); require('electron').app.exit(1)};
process.on('uncaughtException', failure); process.on('unhandledRejection', failure);
import(${JSON.stringify(new URL('../../../tests/fixtures/browser-host.mjs', import.meta.url).href)}).catch(failure);
`)
const environment = {...process.env, BERRY_BROWSER_TEST_DIRECTORY: directory,
  BERRY_BROWSER_HOST_MODULE: process.env.BERRY_BROWSER_HOST_MODULE ?? join(root, 'clients/desktop/browser.mjs')}
delete environment.ELECTRON_RUN_AS_NODE
delete environment.OPENROUTER_API_KEY
const child = spawn(join(directory, 'Berry.exe'), [], {cwd: directory, env: environment, stdio: ['ignore', 'ignore', 'pipe']})
const exited = once(child, 'exit')
let stderr = '', browser, driver, connection, writes = 0
child.stderr.on('data', data => {stderr = (stderr + data).slice(-8192)})
const site = createServer((request, response) => {
  if (request.url === '/save') {writes++; response.end('OK'); return}
  response.setHeader('content-type', 'text/html')
  response.end(`<!doctype html><title>Background witness</title>
    <style>body{margin:0;background:#123456;color:white;height:1940px}#save{display:block;width:96px;height:40px;background:#e02040;color:white;border:0}#marker{width:24px;height:24px;background:#334455}#footer{position:absolute;top:1900px;left:0;width:100px;height:40px;background:#dc9030}</style>
    <button id="save" onclick="fetch('/save').then(()=>{document.querySelector('#status').textContent='Saved';document.querySelector('#marker').style.background='#12cd34'})">Save</button>
    <div id="marker"></div><input id="file" type="file" onchange="document.querySelector('#status').textContent=this.files[0].name">
    <button id="confirm" onclick="document.querySelector('#status').textContent=confirm('Apply?')?'Applied':'Declined'">Confirm</button><p id="status">Ready</p><div id="footer"></div>`)
})
const control = async action => {
  const response = await fetch(connection.control + '/' + action, {signal: AbortSignal.timeout(5000)})
  assert.equal(response.status, 200); return response.json()
}
try {
  const deadline = Date.now() + 30000
  while (!existsSync(join(directory, 'ready.json'))) {
    if (child.exitCode !== null || Date.now() > deadline) throw Error('Guest host did not start: ' + stderr
      + (existsSync(join(directory, 'error.txt')) ? readFileSync(join(directory, 'error.txt'), 'utf8') : ''))
    await delay(50)
  }
  connection = JSON.parse(readFileSync(join(directory, 'ready.json'), 'utf8'))
  await new Promise(resolve => site.listen(0, '127.0.0.1', resolve))
  browser = await new PlaywrightBrowserResource('browser', {embedded: true, headless: true, workspace: directory, profile: join(directory, 'unused'), environment: {}, cdpEndpoint: connection.endpoint}).open()
  const call = async (name, args) => {
    const result = await browser.tools.find(tool => tool.definition.name === name).execute(args, {id: name, signal: AbortSignal.timeout(15000)})
    assert.equal(result.isError, false, JSON.stringify(result)); return JSON.stringify(result.content)
  }
  let round = 0
  for (const mode of ['hide', 'show', 'undock', 'dock', 'minimize', 'hide']) {
    await control(mode)
    await call('browser_navigate', {url: `http://127.0.0.1:${site.address().port}/`})
    await call('browser_click', {target: '#save'})
    assert.match(await call('browser_snapshot', {}), /Saved/)
    const before = await control('state')
    const metrics = await control('metrics')
    const prefix = `${++round}-${mode}`
    for (const [kind, args] of [['viewport', {}], ['element', {target: '#save', element: 'Save button'}],
      ['full', {fullPage: true}], ['jpeg', {type: 'jpeg'}]]) {
      const filename = `${prefix}-${kind}.${kind === 'jpeg' ? 'jpeg' : 'png'}`
      await call('browser_take_screenshot', {filename, scale: 'css', ...args})
      const image = await control('image?file=' + filename)
      if (kind === 'element') {
        assert.equal(image.width, 96); assert.equal(image.height, 40)
        assert.ok(image.colors.button > 3000, JSON.stringify(image))
      } else {
        // Fractional Windows display scaling can round one CSS pixel at capture.
        assert.ok(Math.abs(image.width - (kind === 'full' ? metrics.fullWidth : metrics.width)) <= 1, JSON.stringify(image))
        assert.ok(Math.abs(image.height - (kind === 'full' ? metrics.fullHeight : metrics.height)) <= 1, JSON.stringify(image))
        assert.ok(image.colors.saved > 400, JSON.stringify(image))
        assert.ok(image.colors.background > 100000, JSON.stringify(image))
        if (kind === 'full') assert.ok(image.colors.footer > 3500, JSON.stringify(image))
      }
      const after = await control('state')
      assert.deepEqual(after, before, 'Screenshot cannot show, focus, resize or replace the shell')
    }
    if (mode === 'show' || mode === 'dock') {
      await control('navigate-in-place')
      await control('capture')
      const image = await control('image?file=window.png')
      assert.ok(image.colors.background > 100000 && image.colors.saved > 400,
        'The actual native dock must contain the live guest pixels: ' + JSON.stringify(image))
    }
    await call('browser_click', {target: '#file'})
    writeFileSync(join(directory, 'photo.txt'), 'File chooser witness')
    assert.match(await call('browser_file_upload', {paths: [join(directory, 'photo.txt')]}), /photo.txt/)
    await call('browser_click', {target: '#confirm'})
    const state = await control('state')
    assert.equal(state.dialogs, 0)
    assert.equal(state.enabled, true)
    assert.equal(state.focused, false)
    assert.equal(state.draft, 'untouched')
    assert.equal(state.hiddenOwnersVisible, 0)
    assert.equal(state.windows, 2, 'One render owner is shared by all hidden tabs')
    if (mode === 'hide') assert.equal(state.visible, false)
    assert.match(await call('browser_handle_dialog', {accept: false}), /Declined/)
  }
  assert.equal(writes, 6)
  await browser.close(); browser = undefined
  // Releasing the resource leaves borrowed guests alive. Exercise raw transport
  // disconnection and resource reconnection against that same retained guest.
  driver = await chromium.connectOverCDP(connection.endpoint, {noDefaults:true})
  const retained = driver.contexts()[0].pages()[0]
  await retained.goto(`http://127.0.0.1:${site.address().port}/`)
  await retained.locator('#save').click({timeout:10000})
  await retained.getByText('Saved', {exact:true}).waitFor()
  await driver.close(); driver = undefined
  browser = await new PlaywrightBrowserResource('browser', {embedded: true, headless: true, workspace:directory,profile:join(directory,'unused'),environment:{},cdpEndpoint:connection.endpoint}).open()
  const reconnected = await browser.tools.find(tool=>tool.definition.name==='browser_click').execute({target:'#save'},
    {id:'reconnected',signal:AbortSignal.timeout(15000)})
  assert.equal(reconnected.isError,false,JSON.stringify(reconnected))
  assert.match(JSON.stringify(reconnected.content), /Saved/)
  assert.equal(writes,8)
  writeFileSync(join(directory, 'report.json'), JSON.stringify({status: 'passed', writes, checks: ['no observer overrides', 'hidden', 'shown', 'undocked', 'minimized', 'reconnected', 'file chooser', 'nonmodal confirmation', 'viewport and element dimensions', 'full-page footer pixels', 'PNG and JPEG', 'fresh saved pixels', 'native dock pixels', 'no focus or visibility changes']}))
  console.log('PASS independent Windows guest automation without focus or visibility changes')
} finally {
  await driver?.close()
  await browser?.close()
  if (connection) await control('close').catch(() => {})
  if (child.exitCode === null) child.kill()
  await exited
  site.closeAllConnections(); await new Promise(resolve => site.close(() => resolve()))
}
