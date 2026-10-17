import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {assemblyConfiguration, buildAssembly, openAssembly, startAssembly} from '../composition/assembly.ts'
import {HostComponents} from '../composition/components.ts'
import {MachinePermissions} from '../machine/permissions.ts'
import {address} from '../machine/memory/value.ts'
import {accountService} from '../evals/fixtures/account-service.ts'
import {profile} from './fixtures/cloud-model.ts'
import {classificationProfile} from './fixtures/cloud-classification.ts'
import {modelDefaults} from '../composition/model-defaults.ts'
import {describeModels} from '../composition/models.ts'
import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {GeminiLiveComponent} from '../components/gemini-live/component.ts'
import {GatewayClient, type ModelProfile, type SessionProfile} from '@berry/cloud-client/gateway'
import type {AccountModels} from '../components/models/account.ts'
import type {ComponentHost} from '../components/host.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {CloudGeneration} from '../components/openrouter/cloud-generation.ts'
import {CloudClassification} from '../components/openrouter/cloud-classification.ts'
import {CloudMedia} from '../components/openrouter/cloud-media.ts'
import {OpenRouterGeneration} from '../components/openrouter/generation.ts'
import {CloudGeminiLiveResource} from '../components/gemini-live/cloud.ts'
import type {ComponentRecord} from '../machine/components.ts'

const descriptors = describeModels([new OpenRouterComponent()]).models
const generation = descriptors.find(model => model.connection === modelDefaults.generation.request)!
const classification = descriptors.find(model => model.connection === modelDefaults.classification)!
const image = descriptors.find(model => model.connection === 'openrouter-nano-banana-pro')!
assert.ok(generation.operation === 'generation')
const selected: ModelProfile[] = [
  ...(['berry-cloud-chat-stream-v1', 'berry-cloud-chat-request-v1'] as const).map(kind => ({...profile,
    profile: kind, model: generation.id, revision: address(kind), contextTokens: generation.context_length,
    outputTokens: 131072, reasoningEfforts: ['low', 'medium', 'high', 'xhigh'] as ('low' | 'medium' | 'high' | 'xhigh')[]})),
  {...classificationProfile, model: classification.id, revision: address('initial-account-classification')},
]
const media: ModelProfile = {profile: 'berry-cloud-media-v1', revision: address('account-image'), service: 'images', model: image.id,
  rates: {image: '40000000'}, operation: 'image-generation', settings: {type: 'object', properties: {aspect_ratio: {enum: ['1:1', '16:9']}}},
  defaults: {aspect_ratio: '1:1'}, expiresAt: '2099-01-01T00:00:00.000Z'}
const live: SessionProfile = {profile: 'berry-cloud-gemini-live-v1', revision: address('account-live'), model: 'gemini-3.8-live', service: 'live',
  rates: {input: '3', output: '12'}, minimumCredits: '1000000', maximumCredits: '500000000', contextTokens: 131072, outputTokens: 2048,
  maxDurationSeconds: 600, maxTurns: 64, tools: true, expiresAt: '2099-01-01T00:00:00.000Z'}
const signal = () => AbortSignal.timeout(30000)
const clock = new SystemClock()

function funding(profiles: readonly ModelProfile[]): AccountModels {
  return {source: 'https://cloud.example/api/services/models/v1/models', observedAt: '2026-10-15T00:00:00.000Z', profiles,
    gateway: send => new GatewayClient('https://cloud.example', 'cf0e6d98-3ba5-4a42-8b8a-79ddc08f69e2', async () => 'x'.repeat(43), send),
    access: profile => ({identity: address({account: 'controlled', profile: profile.revision})}),
    live: {origin: 'https://cloud.example', enrollmentId: 'cf0e6d98-3ba5-4a42-8b8a-79ddc08f69e2', credential: async () => 'x'.repeat(43)}}
}
const host = (models: AccountModels, secret?: string): ComponentHost => ({clock, environment: {}, accountModels: () => models,
  access: {content: {retain: async () => 'retained'}} as unknown as NonNullable<ComponentHost['access']>,
  ...(secret ? {secrets: {use: async () => ({value: 'own-openrouter-key', version: 'own-key-1'})} as unknown as NonNullable<ComponentHost['secrets']>} : {})})
const installation = (id: string, secret?: string) => ({id, version: 1, selection: {package: {id}, configuration: secret ? {secret} : {}}}) as unknown as ComponentRecord

test('without its own key, a component reaches each model Cloud opens under its own connection and pays in credits', async () => {
  const component = new OpenRouterComponent(host(funding([...selected, media])), installation('openrouter'))
  await component.start()
  const described = component.describe().models
  const request = described.find(model => model.connection === modelDefaults.generation.request)!
  assert.equal(request.funding, 'account-quota'); assert.equal(request.pricing, null); assert.equal(request.version, selected[1]!.revision)
  assert.ok(request.operation === 'generation' && request.max_output_tokens === 131072 && !request.input_modalities.includes('file'))
  assert.equal(request.settings.properties?.extra_body, undefined, 'Cloud owns supplier routing')
  const decisions = described.find(model => model.connection === modelDefaults.classification)!
  assert.equal(decisions.funding, 'account-quota')
  const nano = described.find(model => model.connection === 'openrouter-nano-banana-pro')!
  assert.equal(nano.funding, 'account-quota'); assert.deepEqual(nano.defaults, {aspect_ratio: '1:1'})
  const other = described.find(model => model.connection === 'openrouter-minimax-m3')!
  assert.equal(other.funding, undefined, 'A model Cloud does not open keeps its own description')
  assert.equal(component.connect(other, undefined, fetch, clock), undefined, 'and needs the user\'s key')
  assert.ok(component.connect(request, undefined, fetch, clock) instanceof CloudGeneration)
  assert.ok(component.connect(decisions, undefined, fetch, clock) instanceof CloudClassification)
  assert.ok(component.connect(nano, undefined, fetch, clock) instanceof CloudMedia)
  assert.deepEqual(describeModels([component]).models.map(model => model.connection), descriptors.map(model => model.connection),
    'Cloud routes add no connection names')
})

test('the user\'s own key carries every model; ambiguous Cloud offers route nothing', async () => {
  const owned = new OpenRouterComponent(host(funding(selected), 'OPENROUTER'), installation('openrouter', 'OPENROUTER'))
  await owned.start()
  const request = owned.describe().models.find(model => model.connection === modelDefaults.generation.request)!
  assert.equal(request.funding, undefined); assert.notEqual(request.pricing, null)
  assert.ok(owned.connect(request, undefined, fetch, clock) instanceof OpenRouterGeneration)
  const twice = new OpenRouterComponent(host(funding([...selected, {...selected[2]!, revision: address('second-offer')}])), installation('openrouter'))
  await twice.start()
  assert.equal(twice.describe().models.find(model => model.connection === modelDefaults.classification)!.funding, undefined)
})

test('Gemini Live reaches Cloud through its qualified conversation connection', async () => {
  const component = new GeminiLiveComponent(host(funding([live])), installation('gemini-live'))
  await component.start()
  const models = component.describe().models
  const conversation = models.find(model => model.connection === 'gemini-live-conversation')!
  assert.ok(conversation.operation === 'generation' && conversation.interaction === 'session' && conversation.funding === 'account-quota')
  assert.equal(conversation.session.budget, undefined, 'Cloud bounds each use in credits')
  assert.ok(component.connect(conversation, undefined, fetch, clock) instanceof CloudGeminiLiveResource)
  assert.ok(models.filter(model => model !== conversation).every(model => model.funding === undefined))
})

test('a new default account machine reaches its authored models through Cloud, starts Home once and retains the same work on restart', {timeout: 90000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-initial-account-')), workspace = join(directory, 'workspace')
  await mkdir(workspace)
  const peer = await accountService({models: selected})
  peer.state.registered = true; peer.state.verified = true; peer.state.password = 'controlled-account-password'
  let host: HostComponents | undefined, opened: Awaited<ReturnType<typeof openAssembly>> | undefined, notifications = 0
  const close = async () => {await opened?.machine.close(); opened = undefined; await host?.close(); host = undefined}
  t.after(async () => {await close(); await peer.close(); await rm(directory, {recursive: true, force: true})})
  const bytes = await buildAssembly(resolve('assemblies/assistant/machine.yaml'))
  const open = async () => {
    host = await new HostComponents({workspace, state: join(directory, 'machine.sqlite'), environment: {}, credentialEnvironment: {},
      accountModelsAvailable: () => {notifications++}}, undefined, assemblyConfiguration(bytes)).open()
    opened = await openAssembly(join(directory, 'machine.sqlite'), bytes, host, {}, fetch, host.code, undefined, host.files)
    return opened
  }
  const account = () => host!.channels(opened!.machine).find(channel => channel.name === 'account')!
  let machine = (await open()).machine
  const original = await new MachinePermissions(machine.state!).read()
  const initial = await account().read(signal()) as any
  await account().send({action: 'select-server', version: initial.server.version, origin: peer.origin}, signal())
  await close(); machine = (await open()).machine
  const signed = await account().send({action: 'signin', email: peer.email, password: peer.state.password}, signal()) as any
  assert.equal(signed.phase, 'connected', signed.message)
  assert.deepEqual(signed.credits, {available: '1000000000', reserved: '0', charged: '0'})
  assert.equal(notifications, 1, 'Newly opened Cloud models reopen an idle machine once')
  assert.equal(signed.models.reopenRequired, true)
  assert.deepEqual(await new MachinePermissions(machine.state!).read(), original, 'Cloud models need no separate grant')
  await close(); const ready = await open(); machine = ready.machine
  const funded = ready.assembly.catalog.resources().filter(resource => resource.descriptor.funding === 'account-quota').map(resource => resource.descriptor.connection)
  assert.deepEqual(funded.sort(), [modelDefaults.classification, modelDefaults.generation.request, modelDefaults.generation.stream].sort())
  const home = await startAssembly(machine, ready.assembly, Date.now(), true)
  assert.ok(home, 'First sign-in must create the ordinary Home without an application setup review')
  const homeSelection = machine.selections.find(item => item.id === 'berry/assistant')!
  assert.ok(homeSelection.preparation)
  assert.ok(machine.installations.find(item => item.root === homeSelection.preparation)?.available)
  assert.equal((await account().read(signal()) as any).models.reopenRequired, false)
  await account().send({action: 'models'}, signal())
  assert.equal(notifications, 1, 'Unchanged Cloud models do not reopen the machine')
  await close(); const restored = await open()
  assert.equal(await startAssembly(restored.machine, restored.assembly, Date.now(), true), home)
  assert.equal(peer.state.signins, 1); assert.equal(peer.state.rotations, 1)
  assert.deepEqual(peer.state.errors, [])
})
