import assert from 'node:assert/strict'
import {mkdtempSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {chromium} from 'playwright-core'
import {Host} from '../composition/host.ts'
import {compose} from '../composition/compose.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {SystemClock} from '../adapters/clock/system.ts'

const {serveAssets} = await import(new URL('../clients/desktop/assets.mjs', import.meta.url).href)
const assets = await serveAssets(resolve('clients/app/dist'), 0)
const token = 'controlled-startup-ui-token'.padEnd(32, 'x')
const machine = await compose(new MemoryStore(), [{id: 'assistant', version: 'test',
  definition: {name: 'assistant', description: 'Startup witness'}, resume: () => null,
  port: {input: true, output: true, limits: {messages: 128, bytes: 65536, pending: 8}},
  step: () => ({state: null, consume: [], calls: [], wait: true}),
}], 1)
const limits = {calls: 16, steps: 64, concurrency: 1, timeout: 60000}
const executionId = await machine.start('assistant', undefined, [], {...limits, deadline: Date.now() + limits.timeout})
const host = new Host(machine, {entry: {target: 'assistant', permissions: [], conversation: true}, executionId,
  limits, token, clientOrigin: assets.url}, new SystemClock())
const directory = mkdtempSync(join(tmpdir(), 'berry-startup-ui-'))
const browser = await chromium.launch({channel: 'chromium', headless: true})
try {
  const connection = {url: await host.listen(), token}
  for (const setup of [false, true]) {
    const page = await browser.newPage({viewport: {width: 1140, height: 860}, colorScheme: setup ? 'dark' : 'light'})
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    await page.addInitScript(({setup}) => {
      let listener: ((state: unknown) => void) | undefined
      let accept: ((connection: unknown) => void) | undefined, reject: ((error: Error) => void) | undefined
      let phase = 'launching', startedAt = Date.now(), attempts = 0
      const begin = () => { attempts++; startedAt = Date.now(); return new Promise((done, fail) => {accept = done; reject = fail}) }
      const state = () => ({status: 'Starting', phase, startedAt})
      Object.assign(window, {berry: {connection: () => setup ? Promise.resolve(null) : begin(), configure: begin,
        view: {id: 'main', dedicated: false}, savedConnection: async () => null, saveConnection: async () => {},
        onDestination: () => () => {},
        onStartup: (fn: typeof listener) => {listener = fn; listener?.(state()); return () => {listener = undefined}},
        onResume: () => () => {}, browser: {present: async () => {}},
      }, startupWitness: {
        phase: (next: string) => {phase = next; listener?.(state())},
        fail: () => reject?.(new Error('Saved history could not be opened: controlled failure')),
        ready: (connection: unknown) => accept?.(connection), attempts: () => attempts,
      }})
    }, {setup})
    await page.clock.install()
    await page.goto(assets.url)
    if (setup) {
      await page.getByRole('textbox', {name: 'OpenRouter API key', exact: true}).fill('controlled-not-a-secret')
      await page.getByRole('button', {name: 'Start machine', exact: true}).click()
    }
    await page.getByRole('heading', {name: 'Opening Berry'}).waitFor()
    await page.evaluate(() => (window as any).startupWitness.phase('history'))
    await page.getByText('Opening your saved history', {exact: true}).waitFor()
    await page.clock.fastForward(61000)
    assert.equal(await page.getByRole('textbox', {name: 'OpenRouter API key'}).count(), 0)
    assert.equal(await page.getByRole('button', {name: 'Try again'}).count(), 0)
    await page.getByText(/Still working/).waitFor()
    await page.screenshot({path: join(directory, setup ? 'loading-dark.png' : 'loading-light.png')})
    await page.evaluate(() => (window as any).startupWitness.fail())
    await page.getByRole('heading', {name: 'Your machine couldn’t start'}).waitFor()
    await page.getByRole('button', {name: 'Show details'}).click()
    await page.getByRole('alert').filter({hasText: 'controlled failure'}).waitFor()
    await page.screenshot({path: join(directory, setup ? 'error-dark.png' : 'error-light.png')})
    await page.getByRole('button', {name: 'Try again', exact: true}).click()
    await page.getByRole('heading', {name: 'Opening Berry'}).waitFor()
    assert.equal(await page.evaluate(() => (window as any).startupWitness.attempts()), 2)
    await page.evaluate(connection => (window as any).startupWitness.ready(connection), connection)
    await page.getByRole('textbox', {name: 'Message', exact: true}).waitFor()
    assert.equal(await page.getByRole('heading', {name: 'Opening Berry'}).count(), 0)
    assert.deepEqual(errors, [])
    await page.close()
  }
  const empty = await compose(new MemoryStore(), [], 1)
  const bare = new Host(empty, {limits, token, clientOrigin: assets.url}, new SystemClock())
  const page = await browser.newPage()
  const bareErrors: string[] = []
  page.on('pageerror', error => bareErrors.push(error.message))
  try {
    const connection = {url: await bare.listen(), token}
    await page.addInitScript(connection => sessionStorage.setItem('berry:connection', JSON.stringify(connection)), connection)
    await page.goto(assets.url)
    await page.getByText('Your machine is ready. Open an agent to begin.', {exact: true}).waitFor()
    assert.equal(await page.getByRole('textbox', {name: 'Message', exact: true}).count(), 0)
    await page.getByRole('button', {name: 'Agents', exact: true}).click()
    await page.getByRole('button', {name: 'Resources', exact: true}).click()
    assert.equal(empty.executions.length, 0)
    await page.screenshot({path: join(directory, 'machine-without-entry.png')})
  } catch (error) {
    await page.screenshot({path: join(directory, 'machine-without-entry-error.png')})
    writeFileSync(join(directory, 'machine-without-entry-error.txt'), JSON.stringify({errors: bareErrors, text: await page.locator('body').innerText()}, null, 2))
    console.error(`Machine without entry evidence: ${directory}`)
    throw error
  } finally {await page.close(); await bare.close()}
  writeFileSync(join(directory, 'report.json'), JSON.stringify({status: 'passed',
    scenarios: ['retained setup', 'new setup', 'phase updates', 'long wait', 'failure details', 'explicit retry', 'ready workspace', 'machine without an entry'],
    note: 'Controlled desktop bridge with real exported renderer and local backend; no inference.'}, null, 2))
  console.log(`PASS startup UI: ${directory}`)
} finally {await browser.close(); await host.close(); await assets.close()}
