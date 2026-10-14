import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {compose} from '../composition/compose.ts'
import {HostComponents} from '../composition/components.ts'
import {HiggsfieldComponent, higgsfieldWebsite} from '../components/higgsfield/component.ts'
import {higgsfieldCredentialImport} from '../components/higgsfield/authorization.ts'

const signal = () => AbortSignal.timeout(10000)
test('Higgsfield website installations coexist with ordinary MCP without grants, login or a second inventory', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-higgsfield-')), workspace = join(directory, 'workspace')
  await mkdir(workspace)
  const machine = await compose(join(directory, 'history.sqlite'), [], 1)
  let owner: HostComponents | undefined
  t.after(async () => {await owner?.close(); await machine.close(); await rm(directory, {recursive: true, force: true})})
  const packages = [{package: 'berry/vault@1'}, {package: 'berry/mcp@5'},
    {id: 'first', package: 'berry/higgsfield@2', config: {authorization: 'FIRST', tools: []}},
    {id: 'second', package: 'berry/higgsfield@2', config: {authorization: 'SECOND', tools: ['*']}},
    {id: 'imported', package: 'berry/higgsfield@2', config: {authorization: 'IMPORTED', authentication: 'cli', tools: []}}]
  const open = async () => {
    owner = await new HostComponents({workspace, state: join(directory, 'machine'), environment: {}, credentialEnvironment: {}}, undefined,
      {packages, capabilities: []}).open()
    return owner.bind(machine, [], {version: 'higgsfield-isolation', entries: () => []})
  }
  const bindings = await open()
  assert.equal(new Set(bindings.map(b => b.id)).size, bindings.length)
  assert.ok(bindings.some(b => b.id === 'mcp.gateway'))
  for (const id of ['first', 'second']) {
    const binding = bindings.find(b => b.id === id + '.mcp')!
    assert.ok(binding && 'tool' in binding)
    assert.deepEqual(binding.tool.catalog!.list(), [], 'Authorization is separate from an agent Tool grant')
    assert.equal(binding.tool.catalog!.resolve(JSON.stringify({server: 'foreign', tool: 'generate', catalog: 'sha256:' + 'a'.repeat(64)}), binding.tool.definition), undefined)
    assert.equal((await binding.tool.execute({}, {id: 'unselected-' + id, signal: signal()})).isError, true)
  }
  const channels = owner!.channels(machine), connections = channels.filter(c => c.name.startsWith('mcp-auth-'))
  assert.equal(connections.length, 3)
  for (const connection of connections) {
    const observation = await connection.read(signal()) as any
    assert.equal(observation.connections[0].status, 'disconnected')
    assert.equal(observation.connections[0].resource, higgsfieldWebsite.resource)
    assert.equal(observation.connections[0].issuer, higgsfieldWebsite.issuer)
  }
  const importChannels = []
  for (const connection of connections) if ((await connection.read(signal()) as any).connections[0].import) importChannels.push(connection)
  assert.equal(importChannels.length, 1)
  assert.equal((await importChannels[0]!.read(signal()) as any).connections[0].import.version, null)
  await assert.rejects(importChannels[0]!.send!({action: 'connect', connection: 'higgsfield', redirectUri: 'http://127.0.0.1/callback'}, signal()), /configured login method/)
  await assert.rejects(importChannels[0]!.send!({action: 'import', connection: 'higgsfield', credential: '{"secret":"fixture-private-value"}', version: null}, signal()), /selected import format/)
  const importedBinding = bindings.find(b => b.id === 'imported.mcp')!
  assert.ok(importedBinding && 'tool' in importedBinding)
  assert.equal(typeof importedBinding.tool.catalog!.list, 'function')
  assert.equal(typeof importedBinding.tool.catalog!.resolve, 'function')
  const components = await channels.find(c => c.name === 'components')!.read(signal()) as any
  for (const id of ['first', 'second']) {
    const row = components.activation.bindings.find((row: any) => row.id === id)
    assert.equal(row.resources.length, 1, 'Activation owns the failed connection; inspection adds no resource')
    assert.equal(row.details[0].value.connections[0].authorization.status, 'disconnected')
    assert.equal(row.details[0].value.connections[0].state, 'unavailable')
    assert.doesNotMatch(JSON.stringify(row.details), /FIRST|SECOND/)
  }
  assert.deepEqual(components.permissions.selected.permissions, [])
  assert.deepEqual(components.permissions.applied.permissions, [])
  const secrets = await channels.find(c => c.name === 'secrets')!.read(signal()) as any
  assert.deepEqual(secrets.entries, [])
  assert.equal(machine.queries.list({limit: 1}).items.length, 0)
  const original = bindings.filter(b => ['mcp.gateway', 'first.mcp', 'second.mcp'].includes(b.id)).map(b => ({id: b.id, version: b.version}))
  await owner!.close()
  const reopened = await open()
  assert.deepEqual(reopened.filter(b => ['mcp.gateway', 'first.mcp', 'second.mcp'].includes(b.id)).map(b => ({id: b.id, version: b.version})), original)
  assert.equal((await owner!.channels(machine).find(c => c.name === 'secrets')!.read(signal()) as any).entries.length, 0)
  assert.deepEqual((HiggsfieldComponent.package.defaults as {tools: readonly string[]}).tools, [])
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
