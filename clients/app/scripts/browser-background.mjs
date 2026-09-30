import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {mkdtempSync, mkdirSync, linkSync, symlinkSync, readdirSync, readFileSync, writeFileSync, existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname, join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {setTimeout as delay} from 'node:timers/promises'
import {Browser} from '../../../adapters/browser/browser.ts'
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
  response.end('<!doctype html><title>Background witness</title><button id="save" onclick="fetch(\'/save\').then(()=>document.querySelector(\'#status\').textContent=\'Saved\')">Save</button><input id="file" type="file" onchange="document.querySelector(\'#status\').textContent=this.files[0].name"><button id="confirm" onclick="document.querySelector(\'#status\').textContent=confirm(\'Apply?\')?\'Applied\':\'Declined\'">Confirm</button><p id="status">Ready</p>')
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
  browser = await Browser.create({workspace: directory, profile: join(directory, 'unused'), environment: {}, cdpEndpoint: connection.endpoint})
  const call = async (name, args) => {
    const result = await browser.tools.find(tool => tool.definition.name === name).execute(args, {id: name, signal: AbortSignal.timeout(15000)})
    assert.equal(result.isError, false, JSON.stringify(result)); return JSON.stringify(result.content)
  }
  for (const mode of ['hide', 'show', 'minimize', 'hide']) {
    await control(mode)
    await call('browser_navigate', {url: `http://127.0.0.1:${site.address().port}/`})
    await call('browser_click', {target: '#save'})
    assert.match(await call('browser_snapshot', {}), /Saved/)
    if (mode === 'show') {
      await call('browser_take_screenshot', {filename: 'viewport.png', scale: 'css'})
      await call('browser_take_screenshot', {filename: 'element.png', scale: 'css', target: '#save', element: 'Save button'})
      await call('browser_take_screenshot', {filename: 'full-page.png', scale: 'css', fullPage: true})
      await control('capture')
    } else {
      const filename = 'unavailable-' + mode + '.png'
      const result = await browser.tools.find(tool => tool.definition.name === 'browser_take_screenshot').execute(
        {filename, scale: 'css'}, {id: filename, signal: AbortSignal.timeout(15000)})
      assert.equal(result.isError, true)
      assert.match(JSON.stringify(result.content), /Screenshot unavailable: Electron cannot capture this hidden native browser view/)
      assert.equal(existsSync(join(directory, 'browser', filename)), false)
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
    if (mode === 'hide') assert.equal(state.visible, false)
    assert.match(await call('browser_handle_dialog', {accept: false}), /Declined/)
  }
  assert.equal(writes, 4)
  await browser.close(); browser = undefined
  // Closing the adapter deliberately closes its pages. A transport disconnect
  // leaves guests alive; exercise that distinct lifecycle without an observer.
  driver = await chromium.connectOverCDP(connection.endpoint, {noDefaults:true})
  const retained = await driver.contexts()[0].newPage()
  await retained.goto(`http://127.0.0.1:${site.address().port}/`)
  await retained.locator('#save').click({timeout:10000})
  await retained.getByText('Saved', {exact:true}).waitFor()
  await driver.close(); driver = undefined
  browser = await Browser.create({workspace:directory,profile:join(directory,'unused'),environment:{},cdpEndpoint:connection.endpoint})
  const reconnected = await browser.tools.find(tool=>tool.definition.name==='browser_click').execute({target:'#save'},
    {id:'reconnected',signal:AbortSignal.timeout(15000)})
  assert.equal(reconnected.isError,false,JSON.stringify(reconnected))
  assert.match(JSON.stringify(reconnected.content), /Saved/)
  assert.equal(writes,6)
  writeFileSync(join(directory, 'report.json'), JSON.stringify({status: 'passed', writes, checks: ['no observer overrides', 'hidden', 'shown', 'minimized', 'reconnected', 'file chooser', 'nonmodal confirmation', 'visible screenshots', 'hidden screenshot refusal']}))
  console.log('PASS independent Windows guest automation without focus or visibility changes')
} finally {
  await driver?.close()
  await browser?.close()
  if (connection) await control('close').catch(() => {})
  if (child.exitCode === null) child.kill()
  await exited
  site.closeAllConnections(); await new Promise(resolve => site.close(() => resolve()))
}
