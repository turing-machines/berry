import assert from 'node:assert/strict'
import {test} from 'node:test'
import {mkdtemp, mkdir, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {assemblyConfiguration, buildAssembly, openAssembly, startAssembly} from '../composition/assembly.ts'
import {HostComponents} from '../composition/components.ts'
import {SecretAdministration} from '../composition/secret-resource.ts'
import type {SecretsSnapshot} from '../machine/secrets.ts'
import {hostedDeclaration} from '../composition/hosted-assembly.ts'
import {readFile} from 'node:fs/promises'
import {profile} from './fixtures/cloud-model.ts'
import {classificationProfile} from './fixtures/cloud-classification.ts'

test('hosted composition accepts the public Responses profiles without widening admitted output ceilings', async () => {
  const source = await readFile('assemblies/assistant/machine.yaml', 'utf8')
  const models = [
    {...profile, profile: 'berry-cloud-responses-request-v1', outputTokens: 16384, revision: 'sha256:' + 'a'.repeat(64)},
    {...profile, profile: 'berry-cloud-responses-stream-v1', outputTokens: 16384, revision: 'sha256:' + 'b'.repeat(64)}, classificationProfile]
  const value = JSON.parse(hostedDeclaration(source, models))
  assert.ok(value.permissions.includes('berry-cloud-' + 'a'.repeat(64)))
  assert.ok(value.permissions.includes('berry-cloud-' + 'b'.repeat(64)))
  assert.throws(() => hostedDeclaration(source, [{...models[0], outputTokens: 4096}, models[1], models[2]]), /Assistant needs/)
})

test('the hosted base supplies ordinary persistent custody without starting work or granting a human session', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-hosted-base-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const state = join(directory, 'machine.sqlite'), workspace = join(directory, 'workspace')
  await mkdir(workspace)
  const hostedAccount = {contract: 'berry-hosted-account-v1' as const, origin: 'https://hosted.example.test', accountId: randomUUID(), machineId: randomUUID()}
  const bytes = await buildAssembly('assemblies/hosted/machine.yaml'), signal = new AbortController().signal
  const open = async () => {
    const host = await new HostComponents({workspace, state, hostedAccount, environment: {PATH: process.env.PATH ?? '/usr/bin:/bin'}},
      undefined, assemblyConfiguration(bytes)).open()
    try {
      const opened = await openAssembly(state, bytes, host, {}, async () => {throw new Error('Fresh hosted base must not dispatch')}, host.code, undefined, host.files)
      const channels = host.channels(opened.machine), secrets = channels.find(channel => channel.name === 'secrets')
      assert.deepEqual(host.hostedAccount(opened.machine), hostedAccount)
      assert.ok(secrets instanceof SecretAdministration)
      assert.equal(await startAssembly(opened.machine, opened.assembly, Date.now()), undefined)
      const account = await channels.find(channel => channel.name === 'account')!.read(signal) as {phase: string; accountId: string; access: unknown}
      assert.equal(account.phase, 'signed-out'); assert.equal(account.accountId, hostedAccount.accountId); assert.equal(account.access, null)
      return {...opened, secrets, close: async () => {try {await opened.machine.close()} finally {await host.close()}}}
    } catch (error) {await host.close(); throw error}
  }
  const first = await open()
  const initial = await first.secrets.read(signal), store = initial.stores.find(store => store.available && store.writable)
  const secret = 'isolated-hosted-custody-value', destination = 'cloud:https://hosted.example.test'
  let retained: SecretsSnapshot
  const machineId = first.machine.id
  try {
    assert.ok(store, 'The published base needs writable custody before account sign-in')
    retained = await first.secrets.send({action: 'create', name: 'WITNESS', store: store.id, identity: store.identity,
      revision: store.revision, value: secret, uses: [destination], hint: 'Isolated custody witness'}, signal)
    assert.ok(!JSON.stringify(retained).includes(secret))
  } finally {await first.close()}
  const reopened = await open()
  try {
    assert.equal(reopened.machine.id, machineId)
    assert.deepEqual((await reopened.secrets.read(signal)).entries, retained.entries)
    assert.deepEqual(await reopened.secrets.custody.reference('WITNESS'), {store: store.id, identity: store.identity, item: 'WITNESS'})
    assert.equal((await reopened.secrets.custody.scoped([{name: 'WITNESS', destination}]).use('WITNESS', destination)).value, secret)
    await assert.rejects(reopened.secrets.custody.scoped([]).use('WITNESS', destination))
    assert.equal((await reopened.secrets.custody.snapshot()).stores[0]!.identity, store.identity)
  } finally {await reopened.close()}
  const foreign = await new HostComponents({workspace, state, hostedAccount: {...hostedAccount, accountId: randomUUID()},
    environment: {PATH: process.env.PATH ?? '/usr/bin:/bin'}}, undefined, assemblyConfiguration(bytes)).open()
  const mismatched = await openAssembly(state, bytes, foreign, {}, async () => {throw new Error('No model request expected')}, foreign.code, undefined, foreign.files)
  try {
    assert.equal(foreign.hostedAccount(mismatched.machine), undefined, 'A configured projection is not a confirmed account binding')
    assert.equal((await foreign.channels(mismatched.machine).find(channel => channel.name === 'account')!.read(signal) as {phase: string}).phase, 'unavailable')
  } finally {await mismatched.machine.close(); await foreign.close()}
})
