import assert from 'node:assert/strict'
import {createHash, randomBytes, randomUUID} from 'node:crypto'
import {mkdir, readFile, readdir, writeFile} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {execFileSync} from 'node:child_process'
import {setTimeout as delay} from 'node:timers/promises'
import {chromium, type Browser, type Page} from 'playwright-core'
import {stringify} from 'yaml'
import {Host} from '../composition/host.ts'
import {HostComponents} from '../composition/components.ts'
import {assemblyConfiguration, buildAssembly, openAssembly} from '../composition/assembly.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {Api, ApiError, type Connection} from '../clients/shared/api.ts'
import type {Binding} from '../machine/control/step.ts'
import type {ComponentContribution} from '../components/contracts.ts'
import {TestComponent} from '../tests/fixtures/component.ts'
import {settings} from '../tests/fixtures/client-navigation.ts'
import {accountService} from '../evals/fixtures/account-service.ts'

// Opt-in actual exported renderer witness. Account responses and the desktop
// bridge are controlled; configuration, HTTP, State, History and reopen are real.
const assetsPath = process.argv[2]
assert.ok(assetsPath, 'Provide an independently exported web asset directory')
const directory = resolve(process.argv[3] ?? join('node_modules/.cache/berry-component-limits-ui', randomUUID()))
await mkdir(directory, {recursive: true, mode: 0o700})
await mkdir(join(directory, 'profile'), {mode: 0o700}) // Refuse reusing an earlier trial profile.
const save = (name: string, value: unknown) => writeFile(join(directory, name), JSON.stringify(value, null, 2) + '\n')
const digest = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex')
async function tree(path: string, prefix = ''): Promise<Record<string, string>> {
  const files: Record<string, string> = {}
  for (const entry of await readdir(path, {withFileTypes: true})) {
    if (entry.isDirectory()) Object.assign(files, await tree(join(path, entry.name), prefix + entry.name + '/'))
    else if (entry.isFile()) files[prefix + entry.name] = digest(await readFile(join(path, entry.name)))
    else throw new Error('Asset closure contains a non-file entry')
  }
  return files
}
await save('source.json', {head: execFileSync('git', ['rev-parse', 'HEAD'], {encoding: 'utf8'}).trim(),
  dirtyDiffSha256: digest(execFileSync('git', ['diff', '--binary', 'HEAD'])),
  scriptSha256: digest(await readFile(new URL(import.meta.url))), assets: await tree(resolve(assetsPath))})
const {serveAssets} = await import(new URL('../clients/desktop/assets.mjs', import.meta.url).href)
const assets = await serveAssets(resolve(assetsPath), 0), peer = await accountService()
peer.state.registered = true; peer.state.verified = true; peer.state.password = 'controlled-ui-fixture-password'; peer.state.name = 'Fixture person'
const originalFetch = globalThis.fetch, requests: {method: string; path: string}[] = [], writes: unknown[] = [], errors: string[] = []
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
  assert.equal(url.origin, peer.origin, 'Only the explicit loopback account peer may receive backend requests')
  requests.push({method: init?.method ?? 'GET', path: url.pathname})
  return originalFetch(input, init)
}
const initialLimits = {calls: 1024, steps: 3072, concurrency: 2, timeout: 3600000}
const reviewedLimits = {calls: 8192, steps: 24576, concurrency: 6, timeout: 3600000}
const workspace = join(directory, 'profile/workspace'), storage = join(directory, 'profile/machine.sqlite'), declaration = join(directory, 'machine.yaml')
await mkdir(workspace)
await writeFile(declaration, stringify({packages: {"berry/vault": {version: "1"}, "ui-witness": {version: "1"}, "retry-connection": {version: "1"}},
  capabilities: ['run-once', 'once', 'retry-read'], entry: null, permissions: ['once'], limits: initialLimits}))
const bytes = await buildAssembly(declaration), token = randomBytes(32).toString('hex'), clock = new SystemClock()
let components: HostComponents | undefined, opened: Awaited<ReturnType<typeof openAssembly>> | undefined, host: Host | undefined
let browser: Browser | undefined, page: Page | undefined, connection: Connection
let calls = 0, activationAttempts = 0, serviceReady = false, reopens = 0
const events: unknown[] = [], signal = () => AbortSignal.timeout(15000)
const binding: Binding = {id: 'run-once', version: '1', definition: {name: 'run-once', description: 'Controlled retained call'},
  step: ({state, results}) => state === null ? {state: true, consume: [], calls: [{target: 'once'}]}
    : {state: true, consume: results.map(item => item.id), calls: [], result: results[0]!.outcome}}
const once: Binding = {id: 'once', version: '1', tool: {definition: {name: 'once', description: 'Count one admitted effect'},
  execute: async () => {calls++; return {isError: false, content: 'original effect'}}}}
const close = async () => {
  await host?.close(); await components?.close(); await opened?.machine.close()
  host = undefined; components = undefined; opened = undefined
}
const channel = (name: string) => {
  const value = components!.channels(opened!.machine).find(item => item.name === name)
  assert.ok(value); return value
}
const read = () => channel('configuration').read(signal()) as Promise<any>
const open = async () => {
  const witness = new TestComponent<ComponentContribution, []>('ui-witness', [], () => ({value: {bindings: [binding, once]}}))
  const retry = new TestComponent<ComponentContribution, []>('retry-connection', [], () => {
    activationAttempts++
    if (!serviceReady) throw new Error('Controlled service is not ready')
    return {value: {bindings: [{id: 'retry-read', version: '1', tool: {definition: {name: 'retry-read', description: 'Observe controlled service'},
      execute: async () => {throw new Error('Activation must never invoke this Tool')}}}]}}
  })
  components = await new HostComponents({workspace, state: storage, environment: {}, credentialEnvironment: {}}, undefined,
    assemblyConfiguration(bytes), [{targets: ['run-once', 'once'], component: witness}, {targets: ['retry-read'], component: retry}]).open()
  opened = await openAssembly(storage, bytes, components, {}, globalThis.fetch, components.code)
}
const serve = async () => {
  host = new Host(opened!.machine, {token, limits: opened!.assembly.limits, clientOrigin: assets.url}, clock, components!.channels(opened!.machine))
  connection = {url: await host.listen(), token, sameHost: true}
  return connection
}
try {
  await open()
  const account = await channel('account').read(signal()) as any
  await channel('account').send({action: 'select-server', version: account.server.version, origin: peer.origin}, signal())
  await close(); await open()
  const signed = await channel('account').send({action: 'signin', email: peer.email, password: peer.state.password}, signal()) as any
  assert.equal(signed.phase, 'connected', signed.message)
  const work = await opened!.machine.start('run-once', undefined, ['once'], {calls: 4, steps: 8, concurrency: 1, deadline: Date.now() + 10000})
  assert.deepEqual(await opened!.machine.run(work), {status: 'completed', content: 'original effect'})
  const originalWork = opened!.machine.inspect(work), machineId = opened!.machine.id, originalExecutions = opened!.machine.executions.length
  const before = await read(), beforeActivation = activationAttempts
  await serve()
  browser = await chromium.launch({channel: 'chromium', headless: true})
  page = await browser.newPage({viewport: {width: 1280, height: 1000}})
  page.setDefaultTimeout(15000)
  page.on('pageerror', error => errors.push(error.message))
  page.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/resources/configuration') writes.push(request.postDataJSON())
  })
  await page.route('**/*', route => ['127.0.0.1', 'localhost'].includes(new URL(route.request().url()).hostname) ? route.continue() : route.abort())
  await page.exposeBinding('limitsWitnessReopen', async (_source, id: string) => {
    assert.equal(id, machineId)
    const previous = await read()
    reopens++; await close(); await open()
    assert.equal(opened!.machine.id, machineId)
    assert.equal(calls, 1); assert.equal(opened!.machine.executions.length, originalExecutions)
    assert.deepEqual(opened!.machine.inspect(work), originalWork)
    events.push({kind: 'reopen', reopens, before: previous.limits, after: (await read()).limits, activationAttempts, calls})
    return serve()
  })
  await page.addInitScript(connection => {
    Object.assign(window, {berry: {connection: async () => connection, savedConnection: async () => connection, saveConnection: async () => {},
      reopen: (id: string) => (window as any).limitsWitnessReopen(id), view: {id: 'component-limits-fixture', dedicated: false},
      onDestination: () => () => {}, onResume: () => () => {}, onStartup: () => () => {},
      notify: async () => false, browser: {present: async () => {}}}})
  }, connection!)
  const componentsPage = async () => {await settings(page!); await page!.getByRole('button', {name: 'Components', exact: true}).click()}
  const limitsPage = async () => {await componentsPage(); await page!.getByRole('button', {name: 'Execution limits', exact: true}).click()}
  const field = (name: string) => page!.getByRole('textbox', {name: 'Execution limits ' + name, exact: true})
  await page.goto(assets.url); await limitsPage()
  await field('concurrency').fill('5')
  await page.getByRole('button', {name: 'Discard limit changes', exact: true}).click()
  assert.equal(await field('concurrency').inputValue(), '2')
  assert.deepEqual((await read()).limits, before.limits); assert.deepEqual(writes, [])
  events.push({kind: 'discard', limits: (await read()).limits, configurationPosts: writes.length})
  for (const [key, value] of Object.entries(reviewedLimits)) await field(key).fill(String(value))
  await page.getByRole('button', {name: 'Save execution limits', exact: true}).click()
  await page.getByTestId('component-changes-pending').waitFor()
  const pending = await read()
  assert.deepEqual(pending.limits.selected, reviewedLimits); assert.deepEqual(pending.limits.applied, initialLimits)
  assert.equal(pending.limits.reopenRequired, true); assert.equal(reopens, 0)
  assert.equal(writes.length, 1); assert.deepEqual(writes[0], {action: 'limits', version: before.limits.version, limits: reviewedLimits})
  await page.screenshot({path: join(directory, 'saved-pending.png'), fullPage: true})
  events.push({kind: 'saved', limits: pending.limits, configurationPosts: writes.length})

  await field('calls').fill('9000')
  const concurrent = {...reviewedLimits, calls: 8193}
  const api = new Api(connection!, originalFetch)
  const latest = await api.resource('configuration', signal(), {action: 'limits', version: pending.limits.version, limits: concurrent}) as any
  await page.getByRole('alert').filter({hasText: 'The saved configuration changed.'}).waitFor()
  assert.equal(await page.getByRole('button', {name: 'Save execution limits', exact: true}).isEnabled(), false)
  await assert.rejects(api.resource('configuration', signal(), {action: 'limits', version: pending.limits.version, limits: reviewedLimits}),
    error => error instanceof ApiError && error.status === 409)
  assert.deepEqual((await read()).limits, latest.limits); assert.equal(writes.length, 1)
  await page.screenshot({path: join(directory, 'stale-draft.png'), fullPage: true})
  await page.getByRole('button', {name: 'Discard limit changes', exact: true}).click()
  assert.equal(await field('calls').inputValue(), '8193')
  events.push({kind: 'stale-draft-refused', limits: latest.limits, configurationPosts: writes.length})
  await page.getByRole('button', {name: 'Apply component changes', exact: true}).click()
  await page.getByTestId('component-changes-pending').waitFor({state: 'detached'})
  await page.getByTestId('taskbar').waitFor(); await limitsPage()
  await page.getByText(/Currently applied: 8193 calls.*6 concurrent calls/).waitFor()
  assert.equal(reopens, 1); assert.equal(activationAttempts, beforeActivation + 1)
  assert.deepEqual((await read()).limits, {...latest.limits, applied: concurrent, reopenRequired: false})
  await page.screenshot({path: join(directory, 'applied-limits.png'), fullPage: true})

  await page.getByRole('button', {name: 'Back to components', exact: true}).click()
  await page.getByTestId('component-activation-retry').waitFor()
  const heldAttempts = activationAttempts
  serviceReady = true
  await delay(1200)
  assert.equal(activationAttempts, heldAttempts, 'Read-only polling cannot retry a failed activation')
  assert.equal((await channel('components').read(signal()) as any).activation.bindings.find((item: any) => item.id === 'retry-connection').status, 'failed')
  await page.getByRole('button', {name: 'Retry component activation', exact: true}).click()
  await page.getByTestId('component-activation-retry').waitFor({state: 'detached'})
  await page.getByTestId('taskbar').waitFor(); await componentsPage()
  await page.getByRole('button', {name: 'Configure retry-connection', exact: true}).filter({hasText: 'Enabled'}).waitFor()
  assert.equal(await page.getByTestId('component-activation-retry').count(), 0)
  assert.equal(reopens, 2); assert.equal(activationAttempts, heldAttempts + 1)
  assert.equal(calls, 1); assert.equal(opened!.machine.executions.length, originalExecutions)
  assert.deepEqual(opened!.machine.inspect(work), originalWork)
  assert.equal(peer.state.relayIssuances, 0); assert.deepEqual(peer.state.errors, []); assert.deepEqual(errors, [])
  await page.screenshot({path: join(directory, 'activation-retried.png'), fullPage: true})
  await save('report.json', {status: 'passed', machineId, reopens, calls, originalExecutions, activationAttempts, limits: (await read()).limits,
    events, configurationPosts: writes, requests, pageErrors: errors, relayIssuances: peer.state.relayIssuances,
    inferenceRequests: requests.filter(request => /generate|responses|chat|live|operations/.test(request.path)),
    scope: 'Actual exported web client and production configuration owners. Controlled loopback account and desktop bridge; no paid inference, media or user profile.'})
  console.log('PASS component limits UI: ' + directory)
} catch (error) {
  if (page && !page.isClosed()) {
    await page.screenshot({path: join(directory, 'failure.png'), fullPage: true}).catch(() => {})
    await writeFile(join(directory, 'failure.txt'), (await page.locator('body').innerText().catch(() => '')).slice(0,20000))
  }
  await save('report.json', {status: 'failed', error: String(error), events, configurationPosts: writes, requests, pageErrors: errors, reopens, calls, activationAttempts})
  console.error('Component limits UI evidence: ' + directory)
  throw error
} finally {
  await browser?.close(); await close(); await peer.close(); await assets.close(); globalThis.fetch = originalFetch
}
