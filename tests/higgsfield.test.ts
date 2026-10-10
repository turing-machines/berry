import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {compose} from '../composition/compose.ts'
import {HostComponents} from '../composition/components.ts'
import {HiggsfieldComponent, higgsfieldWebsite} from '../components/higgsfield/component.ts'

const signal = () => AbortSignal.timeout(10000)
test('Higgsfield website installations coexist with ordinary MCP without grants, login or a second inventory', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-higgsfield-')), workspace = join(directory, 'workspace')
  await mkdir(workspace)
  const machine = await compose(join(directory, 'history.sqlite'), [], 1)
  let owner: HostComponents | undefined
  t.after(async () => {await owner?.close(); await machine.close(); await rm(directory, {recursive: true, force: true})})
  const packages = [{package: 'berry/vault@1'}, {package: 'berry/mcp@2'},
    {id: 'first', package: 'berry/higgsfield@1', config: {authorization: 'FIRST', tools: []}},
    {id: 'second', package: 'berry/higgsfield@1', config: {authorization: 'SECOND', tools: ['*']}}]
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
  assert.equal(connections.length, 2)
  for (const connection of connections) {
    const observation = await connection.read(signal()) as any
    assert.equal(observation.connections[0].status, 'disconnected')
    assert.equal(observation.connections[0].resource, higgsfieldWebsite.resource)
    assert.equal(observation.connections[0].issuer, higgsfieldWebsite.issuer)
  }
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
})
