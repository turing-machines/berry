import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, readFile, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {parse, stringify} from 'yaml'
import {assemblyConfiguration, buildAssembly, openAssembly} from '../composition/assembly.ts'
import {HostComponents} from '../composition/components.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {MachinePermissions} from '../machine/permissions.ts'
import {ComponentManager} from '../machine/components.ts'
import {Agents} from '../machine/agents.ts'
import {Server} from '../server/http.ts'
import {Api} from '../clients/shared/api.ts'
import {pendingAgentSetupStatus, reviewPendingAgent} from '../clients/app/src/pending-agent-setup.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {address} from '../machine/memory/value.ts'
import {CloudGeminiLiveResource} from '../components/gemini-live/cloud.ts'
import {accountService} from '../evals/fixtures/account-service.ts'
import {readModelProfile, type SessionProfile} from '@berry/cloud-client/gateway'
import type {TurnDiscovery} from '@berry/cloud-client/turn'

const signal = () => AbortSignal.timeout(20000)
const live: SessionProfile = {profile: 'berry-cloud-gemini-live-v1', reservation: 'bounded-session-tokens-v1',
  revision: address('fresh-default-live-profile'), service: 'voice', model: 'gemini-3.8-live', meter: address('fresh-default-live-meter'),
  contextTokens: 131072, outputTokens: 1024, maxDurationSeconds: 1800, maxTurns: 256, tools: false,
  minimumCustomerTokens: '1', maximumCustomerTokens: '100000', maximumCompanyTokens: '200000', expiresAt: '2099-01-01T00:00:00.000Z'}
const relay: TurnDiscovery['profiles'][number] = {profile: 'berry-cloud-turn-v1', revision: address('fresh-default-turn-profile'),
  service: 'relay', meter: address('fresh-default-turn-meter'), maxSeconds: 1860, expiresAt: '2099-01-01T00:00:00.000Z'}

async function fixture(t: TestContext, origin?: string) {
  const directory = await mkdtemp(join(tmpdir(), 'berry-cloud-call-defaults-')), workspace = join(directory, 'workspace')
  await mkdir(workspace)
  const originalFetch = globalThis.fetch, outbound: string[] = []
  t.mock.method(globalThis, 'fetch', async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    outbound.push(url)
    assert.ok(origin && new URL(url).origin === origin, 'Only the explicit controlled account peer may receive requests')
    return originalFetch(input, init)
  })
  let store = new MemoryStore(), host: HostComponents | undefined, opened: Awaited<ReturnType<typeof openAssembly>> | undefined
  const close = async () => {
    if (!host || !opened) return
    await host.close()
    const retained = await Array.fromAsync(store.read())
    await opened.machine.close()
    store = new MemoryStore(retained); host = undefined; opened = undefined
  }
  const open = async (bytes: Uint8Array) => {
    assert.equal(opened, undefined)
    host = await new HostComponents({workspace, state: join(directory, 'machine.sqlite'), environment: {}, credentialEnvironment: {}},
      undefined, assemblyConfiguration(bytes)).open()
    opened = await openAssembly(store, bytes, host, {}, fetch, host.code, undefined, host.files)
    return opened
  }
  t.after(async () => {await close(); await host?.close(); await rm(directory, {recursive: true, force: true})})
  const channel = (name: string) => {
    assert.ok(host && opened)
    const channel = host.channels(opened.machine).find(item => item.name === name)
    assert.ok(channel); return channel
  }
  return {directory, outbound, open, close, channel,
    client: (url: string, token: string) => new Api({url, token}, (input, init) => {
      assert.equal(new URL(String(input)).origin, url, 'Only this controlled machine receives client API requests')
      return originalFetch(input, init)
    }, 'poll'),
    account: () => channel('account'),
    components: () => channel('components').read(signal()) as Promise<any>,
    configuration: () => channel('configuration').read(signal()) as Promise<any>}
}

test('voice-only setup keeps voice inert until ordinary sign-in and separate exact model and agent reviews', async t => {
  readModelProfile(live)
  const peer = await accountService({models: [live], relayProfiles: [relay]})
  t.after(() => peer.close())
  peer.state.registered = true; peer.state.verified = true; peer.state.password = 'controlled-password-for-account'
  const f = await fixture(t, peer.origin)
  // This witness deliberately supplies voice alone. Text-account first-run
  // readiness is qualified separately; voice still requires explicit grants.
  const authored = parse(await readFile(resolve('assemblies/assistant/machine.yaml'), 'utf8'))
  delete authored.models.account
  const declaration = join(f.directory, 'voice-only.yaml')
  await writeFile(declaration, stringify(authored))
  const bytes = await buildAssembly(declaration)
  const inputs: Parameters<CloudGeminiLiveResource['prepare']>[0][] = []
  const prepare = CloudGeminiLiveResource.prototype.prepare
  t.mock.method(CloudGeminiLiveResource.prototype, 'prepare', function(this: CloudGeminiLiveResource, ...args: Parameters<typeof prepare>) {
    inputs.push(args[0]); return prepare.apply(this, args)
  })
  let opened = await f.open(bytes)
  assert.deepEqual(opened.assembly.entrySelection, {id: 'berry/assistant'})
  assert.equal(opened.assembly.startup, true)
  assert.deepEqual(opened.assembly.limits, {calls: 8192, steps: 24576, concurrency: 6, timeout: 86400000})
  assert.ok(opened.machine.pendingInstallations.some(item => item.selection.id === 'berry/cloud-call' && item.agents['cloud-call']?.title === 'Voice Call'))
  assert.ok(opened.machine.selections.some(item => item.id === 'berry/assistant'), 'Home remains a separate configured composition')
  const first = await f.components(), rtc = first.selections.find((item: any) => item.id === 'webrtc-audio')
  assert.equal(rtc.selection.package.id, 'webrtc-audio')
  assert.deepEqual(rtc.selection.configuration, {maxSeconds: 1860, taskMaxSeconds: 1860, maxConnections: 1, managedRelay: {serviceRevision: ''}})
  const activation = first.activation.bindings.find((item: any) => item.id === 'webrtc-audio')
  assert.equal(activation.status, 'failed'); assert.match(activation.reason, /Sign in to Berry/)
  assert.equal(opened.machine.targets.some(item => item.id === 'webrtc-audio.open_audio'), false)
  assert.deepEqual(opened.machine.executions, []); assert.deepEqual(f.outbound, [])
  const account = await f.account().read(signal()) as any
  await f.account().send({action: 'select-server', version: account.server.version, origin: peer.origin}, signal())
  await f.close(); opened = await f.open(bytes)
  const permissions = new MachinePermissions(opened.machine.state!), before = await permissions.read()
  assert.ok(before.permissions.includes('webrtc-audio.open_audio') && before.permissions.includes("machine.call.cancel"))
  assert.ok(!before.permissions.some(id => id.includes(live.revision.slice(7))))
  const signed = await f.account().send({action: 'signin', email: peer.email, password: peer.state.password}, signal()) as any
  assert.equal(signed.phase, 'connected', JSON.stringify({message: signed.message, feedback: signed.feedback, errors: peer.state.errors,
    paths: f.outbound.map(url => new URL(url).pathname), enrollment: peer.state.enrollment})); assert.equal(signed.models.available, 1)
  assert.equal(signed.models.reopenRequired, true)
  assert.deepEqual(await permissions.read(), before, 'Commercial discovery cannot grant a model or native authority')
  assert.ok(opened.machine.pendingInstallations.some(item => item.selection.id === 'berry/cloud-call'))
  assert.equal(peer.state.relayDiscoveries, 0, 'Failed activation is not silently retried during account sign-in')
  const applied = await f.account().send({action: 'apply-models', review: signed.models.review}, signal())
  assert.deepEqual(applied, {applied: signed.models.review})
  const selectedPermissions = await permissions.read()
  assert.equal(selectedPermissions.permissions.length, before.permissions.length + 1)
  assert.ok(selectedPermissions.permissions.includes(`berry-cloud-${address(peer.origin).slice(7)}-${live.revision.slice(7)}`))
  await f.close(); opened = await f.open(bytes)
  const after = await f.components(), ready = after.activation.bindings.find((item: any) => item.id === 'webrtc-audio')
  assert.equal(ready.status, 'ready')
  assert.ok(opened.machine.targets.some(item => item.id === 'webrtc-audio.open_audio'))
  const pending = opened.machine.pendingInstallations.find(item => item.selection.id === 'berry/cloud-call')!
  assert.ok(pending); assert.match(pending.reason, /outside the supplied permissions/)
  const voice = opened.assembly.catalog.resources().find(resource => resource.descriptor.interaction === 'session')!
  assert.ok(voice); assert.equal(voice.descriptor.funding, 'account-quota')
  assert.ok(!pending.selection.permissions!.includes(voice.descriptor.connection), 'Applying machine models cannot silently widen a saved agent grant')
  const agents = new Agents(opened.machine, {limits: opened.assembly.limits}, new SystemClock())
  const token = 'controlled-pending-call-review-token', server = new Server(opened.machine, agents, {token, limits: opened.assembly.limits}, new SystemClock())
  try {
    const api = f.client(await server.listen(), token)
    const proposal = await reviewPendingAgent(api, {installation: pending.selection.id, version: pending.selection.version}, signal())
    assert.ok(proposal.prepared && proposal.review)
    assert.deepEqual(proposal.prepared.installation.permissions, ['webrtc-audio.open_audio', "machine.call.read", "machine.call.send", "machine.call.cancel", voice.descriptor.connection].sort())
    assert.deepEqual(opened.machine.selections.find(item => item.id === pending.selection.id), pending.selection, 'Review prepares but does not select or launch')
    assert.equal(await pendingAgentSetupStatus(api, proposal, signal()), 'pending')
    await api.applyInstallation(proposal.selection.id, proposal.selection.version, proposal.prepared.root, proposal.review.review, signal())
    assert.equal(await pendingAgentSetupStatus(api, proposal, signal()), 'selected')
    assert.ok(!opened.machine.pendingInstallations.some(item => item.selection.id === 'berry/cloud-call'), 'Confirmation enables the exact preparation without another reopen')
  } finally {await server.close()}
  const call = agents.list().find(item => item.title === 'Voice Call')!
  assert.ok(call); assert.equal(call.available, true); assert.equal(call.conversation, false); assert.equal(call.acceptsEmptyInput, true)
  assert.ok(inputs.length > 0); assert.ok(inputs.every(input => input.tools.length === 0), 'The prepared voice model receives no external action tools')
  assert.equal(opened.assembly.catalog.resources().filter(resource => resource.descriptor.interaction === 'session').length, 1)
  assert.equal(opened.assembly.catalog.resources().find(resource => resource.descriptor.interaction === 'session')!.descriptor.funding, 'account-quota')
  assert.deepEqual(await new MachinePermissions(opened.machine.state!).read(), selectedPermissions)
  assert.equal(peer.state.relayDiscoveries, 1); assert.equal(peer.state.relayIssuances, 0)
  assert.deepEqual(peer.state.errors, []); assert.deepEqual(opened.machine.executions, [])
  assert.equal(peer.state.signins, 1); assert.equal(peer.state.rotations, 1)
})

test('fresh voice defaults never add selections, authority or limits to an existing predecessor machine', async t => {
  const f = await fixture(t), current = parse(await readFile(resolve('assemblies/assistant/machine.yaml'), 'utf8'))
  // The captured predecessor predates the explicit first-account model policy.
  delete current.models.account
  const oldLimits = {calls: 1024, steps: 3072, concurrency: 2, timeout: 86400000}
  const predecessor = {...current, limits: oldLimits,
    // machine.call.cancel is also a Builder capability; only voice-specific authority
    // is absent here. Reopening still must retain the entire original grant set.
    permissions: current.permissions.filter((id: string) => id !== 'webrtc-audio.open_audio'),
    capabilities: current.capabilities.filter((id: string) => id !== 'webrtc-audio.open_audio'),
    packages: Object.fromEntries(Object.entries(current.packages).filter(([name]) => !['berry/webrtc-audio', 'berry/cloud-call'].includes(name)))}
  const file = join(f.directory, 'predecessor.yaml')
  await writeFile(file, stringify(predecessor))
  let opened = await f.open(await buildAssembly(file))
  const id = opened.machine.id, source = await opened.machine.state!.get('machine.configuration', 'source')
  const permissions = await new MachinePermissions(opened.machine.state!).read()
  await opened.machine.selectInstallation('cloud-call', 0, null)
  const manager = new ComponentManager(opened.machine.state!, [])
  const removed = await manager.read('serper')
  await manager.select('serper', removed.version, null)
  const selections = opened.machine.selections, components = await manager.list()
  await f.close(); opened = await f.open(await buildAssembly(resolve('assemblies/assistant/machine.yaml')))
  assert.equal(opened.machine.id, id)
  assert.deepEqual(opened.assembly.limits, oldLimits)
  assert.deepEqual(await opened.machine.state!.get('machine.configuration', 'source'), source)
  assert.deepEqual(await new MachinePermissions(opened.machine.state!).read(), permissions)
  assert.deepEqual(opened.machine.selections, selections)
  assert.deepEqual(await new ComponentManager(opened.machine.state!, []).list(), components)
  assert.equal(opened.machine.targets.some(item => item.id === 'webrtc-audio.open_audio'), false)
  assert.deepEqual(opened.machine.executions, []); assert.deepEqual(f.outbound, [])
})
