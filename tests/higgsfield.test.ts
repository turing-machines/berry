import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {compose} from '../composition/compose.ts'
import {HostComponents} from '../composition/components.ts'
import {HiggsfieldComponent, HiggsfieldCompactComponent, HiggsfieldRecoverableComponent, higgsfieldWebsite} from '../components/higgsfield/component.ts'
import {higgsfieldCredentialImport} from '../components/higgsfield/authorization.ts'

const signal = () => AbortSignal.timeout(10000)
test('Higgsfield website installations coexist with ordinary MCP without grants, login or a second inventory', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-higgsfield-')), workspace = join(directory, 'workspace')
  await mkdir(workspace)
  const machine = await compose(join(directory, 'history.sqlite'), [], 1)
  let owner: HostComponents | undefined
  t.after(async () => {await owner?.close(); await machine.close(); await rm(directory, {recursive: true, force: true})})
  const packages = [{package: 'berry/vault@1'}, {package: 'berry/mcp@2'},
    {id: 'first', package: 'berry/higgsfield@1', config: {authorization: 'FIRST', tools: []}},
    {id: 'second', package: 'berry/higgsfield@1', config: {authorization: 'SECOND', tools: ['*']}},
    {id: 'imported', package: 'berry/higgsfield@2', config: {authorization: 'IMPORTED', authentication: 'cli', tools: []}},
    {id: 'recoverable', package: 'berry/higgsfield@3', config: {authorization: 'RECOVERABLE', authentication: 'cli', tools: []}}]
  const open = async () => {
    owner = await new HostComponents({workspace, state: join(directory, 'machine'), environment: {}, credentialEnvironment: {}}, undefined,
      {packages, capabilities: []}).open()
    return owner.bind(machine, [], {version: 'higgsfield-isolation', entries: () => []})
  }
  const bindings = await open()
  assert.equal(new Set(bindings.map(b => b.id)).size, bindings.length)
  assert.ok(bindings.some(b => b.id === 'mcp'))
  for (const id of ['first', 'second']) {
    const binding = bindings.find(b => b.id === id + '.mcp')!
    assert.ok(binding && 'tool' in binding)
    const observation = await binding.tool.execute({action: 'servers'}, {id: 'read-' + id, signal: signal()})
    assert.equal(observation.isError, false)
    assert.equal((observation.content as any).servers.length, 1)
    const outside = await binding.tool.execute({action: 'list', server: 'foreign'}, {id: 'foreign-' + id, signal: signal()})
    assert.equal(outside.isError, true)
  }
  const channels = owner!.channels(machine), connections = channels.filter(c => c.name.startsWith('mcp-auth-'))
  assert.equal(connections.length, 4)
  for (const connection of connections) {
    const observation = await connection.read(signal()) as any
    assert.equal(observation.connections[0].status, 'disconnected')
    assert.equal(observation.connections[0].resource, higgsfieldWebsite.resource)
    assert.equal(observation.connections[0].issuer, higgsfieldWebsite.issuer)
  }
  const importChannels = []
  for (const connection of connections) if ((await connection.read(signal()) as any).connections[0].import) importChannels.push(connection)
  assert.equal(importChannels.length, 2)
  assert.equal((await importChannels[0]!.read(signal()) as any).connections[0].import.version, null)
  await assert.rejects(importChannels[0]!.send!({action: 'connect', connection: 'higgsfield', redirectUri: 'http://127.0.0.1/callback'}, signal()), /configured login method/)
  await assert.rejects(importChannels[0]!.send!({action: 'import', connection: 'higgsfield', credential: '{"secret":"fixture-private-value"}', version: null}, signal()), /selected import format/)
  const importedBinding = bindings.find(b => b.id === 'imported.mcp')!
  assert.ok(importedBinding && 'tool' in importedBinding)
  assert.ok(importedBinding.tool.definition.input!.properties!.action!.enum!.includes('describe'))
  const recoverable = bindings.find(b => b.id === 'recoverable.mcp')!
  assert.ok(recoverable && 'tool' in recoverable && recoverable.tool.recover)
  assert.equal(importedBinding.tool.recover, undefined, 'The accepted predecessor remains exact')
  const components = await channels.find(c => c.name === 'components')!.read(signal()) as any
  for (const id of ['first', 'second']) {
    const row = components.activation.bindings.find((row: any) => row.id === id)
    assert.deepEqual(row.resources, [], 'Status inspection does not open the vendor transport')
    assert.equal(row.details[0].value.connections[0].authorization.status, 'disconnected')
    assert.equal(row.details[0].value.connections[0].state, 'configured')
    assert.doesNotMatch(JSON.stringify(row.details), /FIRST|SECOND/)
  }
  assert.deepEqual(components.permissions.selected.permissions, [])
  assert.deepEqual(components.permissions.applied.permissions, [])
  const secrets = await channels.find(c => c.name === 'secrets')!.read(signal()) as any
  assert.deepEqual(secrets.entries, [])
  assert.equal(machine.queries.list({limit: 1}).items.length, 0)
  const original = bindings.filter(b => ['mcp', 'first.mcp', 'second.mcp'].includes(b.id)).map(b => ({id: b.id, version: b.version}))
  await owner!.close()
  const reopened = await open()
  assert.deepEqual(reopened.filter(b => ['mcp', 'first.mcp', 'second.mcp'].includes(b.id)).map(b => ({id: b.id, version: b.version})), original)
  assert.equal((await owner!.channels(machine).find(c => c.name === 'secrets')!.read(signal()) as any).entries.length, 0)
  assert.equal(HiggsfieldComponent.package.defaults.tools.length, 0)
  assert.equal(HiggsfieldCompactComponent.package.defaults.tools.length, 0)
  assert.equal(HiggsfieldRecoverableComponent.package.defaults.tools.length, 0)
})

test('Higgsfield CLI import decodes the explicit vendor export without accepting endpoint or client overrides', () => {
  const value = {auth_version: 2, access_token: 'fixture-access', refresh_token: 'fixture-refresh', expires_at: 1791730000,
    token_type: 'bearer', scope: 'user:org:read email profile offline_access'}
  assert.deepEqual(higgsfieldCredentialImport.decode(JSON.stringify(value)), {expiresAt: value.expires_at * 1000,
    tokens: {access_token: value.access_token, refresh_token: value.refresh_token, token_type: value.token_type, scope: value.scope}})
  for (const input of [{...value, auth_version: 1}, {...value, client_id: 'other-client'}, {...value, issuer: 'https://other.invalid'},
    {...value, expires_at: '1791730000'}, {...value, expires_at: Number.MAX_SAFE_INTEGER}, {...value, refresh_token: null}])
    assert.throws(() => higgsfieldCredentialImport.decode(JSON.stringify(input)), /Unsupported Higgsfield/)
})
