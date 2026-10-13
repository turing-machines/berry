import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {assemblyConfiguration, buildAssembly, openAssembly, startAssembly} from '../composition/assembly.ts'
import {initializeAccountModels} from '../composition/cloud-account.ts'
import {compose} from '../composition/compose.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {HostComponents} from '../composition/components.ts'
import {MachinePermissions} from '../machine/permissions.ts'
import {address} from '../machine/memory/value.ts'
import {accountService} from '../evals/fixtures/account-service.ts'
import {profile} from './fixtures/cloud-model.ts'
import {classificationProfile} from './fixtures/cloud-classification.ts'
import {modelDefaults} from '../composition/model-defaults.ts'
import {describeModels} from '../composition/models.ts'
import {OpenRouterComponent} from '../components/openrouter/component.ts'
import type {ModelProfile} from '@berry/cloud-client/gateway'

const descriptors = describeModels([new OpenRouterComponent()]).models
const generation = descriptors.find(model => model.connection === modelDefaults.generation.request)!
const classification = descriptors.find(model => model.connection === modelDefaults.classification)!
assert.ok(generation.operation === 'generation')
const selected: ModelProfile[] = [
  ...(['berry-cloud-chat-stream-v1', 'berry-cloud-chat-request-v1'] as const).map(kind => ({...profile,
    profile: kind, model: generation.id, revision: address(kind), contextTokens: generation.context_length,
    outputTokens: 131072, reasoningEfforts: ['low', 'medium', 'high', 'xhigh'] as ('low' | 'medium' | 'high' | 'xhigh')[]})),
  {...classificationProfile, model: classification.id + '-20260917', revision: address('initial-account-classification')},
]
const signal = () => AbortSignal.timeout(30000)

test('a new default account machine resolves only authored models, starts Home once and retains the same work on restart', {timeout: 90000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-initial-account-')), workspace = join(directory, 'workspace')
  await mkdir(workspace)
  const extra = {...selected[1]!, revision: address('older-profile-of-the-same-model')}
  const peer = await accountService({models: [...selected, extra], preference: selected.map(profile => profile.revision)})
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
  assert.deepEqual(machine.selections, [], 'A fresh account machine must not freeze empty pending grants')
  const original = await new MachinePermissions(machine.state!).read()
  const initial = await account().read(signal()) as any
  await account().send({action: 'select-server', version: initial.server.version, origin: peer.origin}, signal())
  await close(); machine = (await open()).machine
  const signed = await account().send({action: 'signin', email: peer.email, password: peer.state.password}, signal()) as any
  assert.equal(signed.phase, 'connected', signed.message)
  assert.equal(notifications, 1)
  const granted = await new MachinePermissions(machine.state!).read()
  assert.equal(granted.permissions.length, original.permissions.length + selected.length)
  assert.ok(!granted.permissions.some(id => id.endsWith(extra.revision.slice(7))))
  assert.ok(original.permissions.every(id => granted.permissions.includes(id)))
  assert.deepEqual(machine.executions, [])
  await close(); const ready = await open(); machine = ready.machine
  const home = await startAssembly(machine, ready.assembly, Date.now(), true)
  assert.ok(home, 'First sign-in must create the ordinary Home without an application setup review')
  const homeSelection = machine.selections.find(item => item.id === 'berry/assistant')!
  assert.ok(homeSelection.preparation)
  assert.ok(machine.installations.find(item => item.root === homeSelection.preparation)?.available)
  const builder = machine.selections.find(item => item.id === 'berry/agent-builder')!
  assert.ok(builder.preparation && machine.installations.find(item => item.root === builder.preparation)?.available)
  const before = await new MachinePermissions(machine.state!).read()
  await account().send({action: 'models'}, signal())
  assert.deepEqual(await new MachinePermissions(machine.state!).read(), before)
  assert.equal(notifications, 1, 'Catalog refresh must not reopen an existing conversation')
  await close(); const restored = await open()
  assert.equal(await startAssembly(restored.machine, restored.assembly, Date.now(), true), home)
  assert.deepEqual(await new MachinePermissions(restored.machine.state!).read(), before)
  assert.equal(peer.state.signins, 1); assert.equal(peer.state.rotations, 1)
  assert.deepEqual(peer.state.errors, [])
})


test('initial account resolution refuses ambiguous catalogs, changed ceilings and existing selections', async t => {
  const machine = await compose(new MemoryStore(), [], 1)
  t.after(() => machine.close())
  const authority = new MachinePermissions(machine.state!), configured = [modelDefaults.generation.stream, modelDefaults.generation.request, modelDefaults.classification]
  const original = await authority.initialize(configured), providers = [new OpenRouterComponent()]
  const apply = (profiles: readonly ModelProfile[]) => initializeAccountModels(machine, configured, configured, providers, profiles, 'berry-cloud', [])
  await apply(selected.slice(0, 2))
  assert.deepEqual(await authority.read(), original)
  await apply([...selected, {...selected[0]!, revision: address('ambiguous-equivalent-profile')}])
  assert.deepEqual(await authority.read(), original)
  const narrowed = await authority.select(original.version, configured.slice(1))
  await apply(selected)
  assert.deepEqual(await authority.read(), narrowed)
  const restored = await authority.select(narrowed.version, configured)
  await machine.selectInstallation('removed-by-user', 0, null)
  await apply(selected)
  assert.deepEqual(await authority.read(), restored, 'A removal is an existing selection, not an unused default')
})
