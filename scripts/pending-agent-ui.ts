import assert from 'node:assert/strict'
import {createHash, randomBytes, randomUUID} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {mkdir, readFile, readdir, writeFile} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {chromium, type Browser, type Page} from 'playwright-core'
import {Host} from '../composition/host.ts'
import {HostComponents} from '../composition/components.ts'
import {assemblyConfiguration, buildAssembly, openAssembly} from '../composition/assembly.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {Api, type Connection} from '../clients/shared/api.ts'
import {MachinePermissions} from '../machine/permissions.ts'
import {address} from '../machine/memory/value.ts'
import {allAgents} from '../tests/fixtures/client-navigation.ts'
import {accountService} from '../evals/fixtures/account-service.ts'
import type {SessionProfile} from '@berry/cloud-client/gateway'
import type {TurnDiscovery} from '@berry/cloud-client/turn'

// Opt-in renderer witness: the actual default assembly, installation owners,
// account admission and HTTP API. No startup instance, provider call or media.
const assetsPath = process.argv[2]
assert.ok(assetsPath, 'Provide an independently exported web asset directory')
const directory = resolve(process.argv[3] ?? join('node_modules/.cache/berry-pending-agent-ui', randomUUID()))
await mkdir(directory, {recursive: true, mode: 0o700})
await mkdir(join(directory, 'profile'), {mode: 0o700}) // Never reuse a previous trial.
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
await writeFile(join(directory, 'script.ts'), await readFile(new URL(import.meta.url)))
const live: SessionProfile = {profile: 'berry-cloud-gemini-live-v1', reservation: 'bounded-session-tokens-v1',
  revision: address('pending-ui-live-profile'), service: 'voice', model: 'gemini-3.8-live', meter: address('pending-ui-live-meter'),
  contextTokens: 131072, outputTokens: 1024, maxDurationSeconds: 1800, maxTurns: 256, tools: false,
  minimumCustomerTokens: '1', maximumCustomerTokens: '100000', maximumCompanyTokens: '200000', expiresAt: '2099-01-01T00:00:00.000Z'}
const relay: TurnDiscovery['profiles'][number] = {profile: 'berry-cloud-turn-v1', revision: address('pending-ui-turn-profile'),
  service: 'relay', meter: address('pending-ui-turn-meter'), maxSeconds: 1860, expiresAt: '2099-01-01T00:00:00.000Z'}
const {serveAssets} = await import(new URL('../clients/desktop/assets.mjs', import.meta.url).href)
const assets = await serveAssets(resolve(assetsPath), 0), peer = await accountService({models: [live], relayProfiles: [relay]})
peer.state.registered = true; peer.state.verified = true; peer.state.password = 'controlled-ui-fixture-password'; peer.state.name = 'Fixture person'
const originalFetch = globalThis.fetch, requests: {method: string; path: string}[] = [], errors: string[] = []
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
  assert.equal(url.origin, peer.origin, 'Only the explicit loopback account peer may receive backend requests')
  requests.push({method: init?.method ?? 'GET', path: url.pathname})
  return originalFetch(input, init)
}
const workspace = join(directory, 'profile/workspace'), storage = join(directory, 'profile/machine.sqlite')
await mkdir(workspace)
const bytes = await buildAssembly(resolve('assemblies/assistant/machine.yaml')), token = randomBytes(32).toString('hex')
let components: HostComponents | undefined, opened: Awaited<ReturnType<typeof openAssembly>> | undefined, host: Host | undefined
let browser: Browser | undefined, page: Page | undefined, connection: Connection
const signal = () => AbortSignal.timeout(20000)
const events: unknown[] = [], writes: {path: string; body: any}[] = []
let lostAcknowledgements = 0, statusReadsAfterLoss = 0, reopenRequests = 0
let committedVersion: number | undefined
const close = async () => {await host?.close(); await components?.close(); await opened?.machine.close(); host = undefined; components = undefined; opened = undefined}
const open = async () => {
  components = await new HostComponents({workspace, state: storage, environment: {}, credentialEnvironment: {}}, undefined, assemblyConfiguration(bytes)).open()
  opened = await openAssembly(storage, bytes, components, {}, globalThis.fetch, components.code, undefined, components.files)
}
const channel = (name: string) => {
  const value = components!.channels(opened!.machine).find(item => item.name === name)
  assert.ok(value); return value
}
const selected = () => opened!.machine.selections.find(item => item.id === 'cloud-call')!
const mutations = () => writes.filter(item => item.path === '/installations/cloud-call' && !item.body.dryRun)
try {
  await open()
  assert.deepEqual(opened!.machine.executions, [])
  const initial = await channel('account').read(signal()) as any
  await channel('account').send({action: 'select-server', version: initial.server.version, origin: peer.origin}, signal())
  await close(); await open()
  const signed = await channel('account').send({action: 'signin', email: peer.email, password: peer.state.password}, signal()) as any
  assert.equal(signed.phase, 'connected', signed.message); assert.equal(signed.models.available, 1)
  await channel('account').send({action: 'apply-models', review: signed.models.review}, signal())
  await close(); await open()
  const before = selected(), permissions = await new MachinePermissions(opened!.machine.state!).read()
  assert.ok(opened!.machine.pendingInstallations.some(item => item.selection.id === before.id))
  assert.equal(peer.state.relayDiscoveries, 1); assert.equal(peer.state.relayIssuances, 0)
  assert.deepEqual(opened!.machine.executions, [])
  host = new Host(opened!.machine, {token, limits: opened!.assembly.limits, clientOrigin: assets.url}, new SystemClock(), components!.channels(opened!.machine))
  connection = {url: await host.listen(), token, sameHost: true}
  const api = new Api(connection, originalFetch)
  const pending = (await api.info(signal())).pending!.find(item => item.id === before.id)!
  assert.ok(pending); assert.equal(pending.agents.length, 1)
  browser = await chromium.launch({channel: 'chromium', headless: true})
  page = await browser.newPage({viewport: {width: 1280, height: 1100}})
  page.setDefaultTimeout(15000); page.on('pageerror', error => errors.push(error.message))
  await page.exposeBinding('pendingWitnessUnexpectedReopen', () => {reopenRequests++; throw new Error('Agent setup cannot reopen the machine')})
  await page.addInitScript(connection => {
    Object.assign(window, {berry: {connection: async () => connection, savedConnection: async () => connection, saveConnection: async () => {},
      reopen: () => (window as any).pendingWitnessUnexpectedReopen(), view: {id: 'pending-agent-fixture', dedicated: false},
      onDestination: () => () => {}, onResume: () => () => {}, onStartup: () => () => {},
      notify: async () => false, browser: {present: async () => {}}}})
  }, connection)
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url())
    if (!['127.0.0.1', 'localhost'].includes(url.hostname)) {await route.abort(); return}
    if (url.origin === connection.url && request.method() === 'POST') {
      const body = request.postDataJSON()
      writes.push({path: url.pathname, body})
      assert.ok(!url.pathname.endsWith('/start'), 'The witness must never invoke an agent')
      if (url.pathname === '/installations/cloud-call' && !body.dryRun) {
        assert.equal(lostAcknowledgements, 0, 'A lost acknowledgement must never repeat the selection write')
        const response = await route.fetch({maxRetries: 0})
        assert.equal(response.status(), 200)
        const receipt = await response.json()
        assert.equal(receipt.id, before.id); assert.equal(receipt.root, before.root)
        assert.equal(receipt.preparation, body.root)
        assert.ok(Number.isSafeInteger(receipt.version) && receipt.version > before.version)
        committedVersion = receipt.version
        lostAcknowledgements++
        events.push({kind: 'committed-response-dropped', receipt})
        await route.abort('failed'); return
      }
    }
    if (lostAcknowledgements && request.method() === 'GET' && url.pathname === '/installations') statusReadsAfterLoss++
    await route.continue()
  })
  await page.goto(assets.url); await allAgents(page)
  await page.getByRole('button', {name: 'Review setup for Voice Call', exact: true}).click()
  await page.getByRole('button', {name: 'Review required access for Voice Call', exact: true}).click()
  await page.getByRole('button', {name: 'Confirm setup for Voice Call', exact: true}).waitFor()
  assert.deepEqual(selected(), before); assert.equal(mutations().length, 0)
  assert.deepEqual(opened!.machine.executions, [])
  await page.screenshot({path: join(directory, 'review.png'), fullPage: true})
  await page.getByRole('button', {name: 'Cancel setup review', exact: true}).click()
  await page.getByRole('button', {name: 'Review required access for Voice Call', exact: true}).waitFor()
  assert.deepEqual(selected(), before); assert.equal(mutations().length, 0)
  assert.deepEqual(opened!.machine.executions, [])
  events.push({kind: 'cancel-inert', selection: selected(), selectionWrites: mutations().length, executions: 0})
  await page.screenshot({path: join(directory, 'cancelled.png'), fullPage: true})
  await page.getByRole('button', {name: 'Review required access for Voice Call', exact: true}).click()
  await page.getByRole('button', {name: 'Confirm setup for Voice Call', exact: true}).click()
  const start = page.getByRole('button', {name: 'Start Voice Call', exact: true})
  await start.waitFor(); assert.equal(await start.isEnabled(), true)
  assert.equal(lostAcknowledgements, 1); assert.ok(statusReadsAfterLoss >= 1)
  assert.equal(mutations().length, 1); assert.equal(reopenRequests, 0)
  assert.equal(selected().id, before.id); assert.equal(selected().root, before.root)
  assert.equal(selected().version, committedVersion); assert.equal(selected().preparation, mutations()[0]!.body.root)
  const reviews = writes.filter(item => item.path === '/installations/cloud-call' && item.body.dryRun)
  assert.equal(reviews.length, 2); assert.equal(reviews[0]!.body.root, reviews[1]!.body.root)
  const ready = (await api.info(signal())).agents.find(item => item.title === 'Voice Call')!
  assert.ok(ready.available && ready.acceptsEmptyInput && !ready.conversation)
  assert.equal(ready.selection?.id, before.id); assert.equal(ready.id, pending.agents[0]!.id)
  assert.deepEqual(await new MachinePermissions(opened!.machine.state!).read(), permissions)
  assert.deepEqual(opened!.machine.executions, []); assert.deepEqual(await api.instances(signal()), [])
  assert.equal(peer.state.relayIssuances, 0); assert.deepEqual(peer.state.errors, []); assert.deepEqual(errors, [])
  await page.screenshot({path: join(directory, 'ready-without-start.png'), fullPage: true})
  await save('report.json', {status: 'passed', machineId: opened!.machine.id, before, after: selected(), agent: ready,
    events, installationRequests: writes.filter(item => item.path === '/installations/cloud-call'),
    lostAcknowledgements, statusReadsAfterLoss, reopenRequests, executions: 0, instances: 0,
    relayIssuances: peer.state.relayIssuances, requests, pageErrors: errors,
    scope: 'Actual exported shared Agents renderer, default assembly and real installation owners. Controlled Cloud discovery and sign-in, no startup Home instance, paid inference, media, physical devices or user profile.'})
  console.log('PASS pending agent UI: ' + directory)
} catch (error) {
  if (page && !page.isClosed()) {
    await page.screenshot({path: join(directory, 'failure.png'), fullPage: true}).catch(() => {})
    await writeFile(join(directory, 'failure.txt'), (await page.locator('body').innerText().catch(() => '')).slice(0, 20000))
  }
  await save('report.json', {status: 'failed', error: String(error), events, writes, requests, pageErrors: errors,
    lostAcknowledgements, statusReadsAfterLoss, reopenRequests, executions: opened?.machine.executions.length})
  throw error
} finally {
  await browser?.close(); await close(); await peer.close(); await assets.close(); globalThis.fetch = originalFetch
}
