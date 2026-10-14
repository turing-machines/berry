import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {stringify} from 'yaml'
import {HostComponents} from '../composition/components.ts'
import {defaultConfiguration} from '../composition/distribution.ts'
import {buildAssembly, openAssembly, assemblyConfiguration} from '../composition/assembly.ts'
import {FileStore} from '../adapters/stores/file.ts'
import {buildDirectory} from '../adapters/workspace/directory.ts'
import {importBundle, exportBundle} from '../machine/memory/bundle.ts'
import {reference} from '../machine/memory/memory.ts'
import {packageBundle} from '../machine/package.ts'
import {buildComposition} from '../native/build.ts'
import type {ComponentSnapshot} from '../machine/components.ts'

// An actual separately packaged stdio MCP server and its own dependency. The
// distribution supplies only Node, Computer and the public component SDK.
const server = `import {createInterface} from 'node:readline';
import {processValue} from './operation.mjs';
const input = createInterface({input: process.stdin});
for await (const line of input) {
  const message = JSON.parse(line);
  if (message.id === undefined) continue;
  let result;
  if (message.method === 'initialize') result = {protocolVersion: '2025-11-25', capabilities: {tools: {}}, serverInfo: {name: 'solution-owned', version: '1'}};
  else if (message.method === 'tools/list') result = {tools: [{name: 'process', inputSchema: {type: 'object', properties: {value: {type: 'string'}}, required: ['value'], additionalProperties: false}}]};
  else if (message.method === 'tools/call') result = {content: [{type: 'text', text: processValue(message.params.arguments.value)}], structuredContent: {units: '1', receipt: 'original-helper-receipt'}};
  else {process.stdout.write(JSON.stringify({jsonrpc: '2.0', id: message.id, error: {code: -32601, message: 'Unknown method'}}) + '\\n'); continue;}
  process.stdout.write(JSON.stringify({jsonrpc: '2.0', id: message.id, result}) + '\\n');
}`
const entry = `import {Component, MCPConnections} from './berry-sdk.mjs';
import {fileURLToPath} from 'node:url';
export default class Solution extends Component {
  constructor(host, record, dependencies) {
    super(record.id, [...dependencies.values()]); this.host = host; this.recordVersion = record.version;
    this.computer = dependencies.get('computer');
  }
  start() {
    this.client = new MCPConnections({component: this.id, componentVersion: this.recordVersion}, {servers: [{id: 'helper', transport: 'stdio', command: process.execPath,
      args: [fileURLToPath(new URL('./server.mjs', import.meta.url))], tools: ['process']}]}, this.host.services, this.host.secrets, fetch, this.host.access);
    const operation = this.client.scope('solution.helper', ['helper']).tool.catalog;
    return {channels: [this.client.channel(this.host.clock)], bindings: [{id: 'solution.run', version: 'solution-operation', tool: {
      definition: {name: 'solution.run', description: 'Invoke the packaged solution helper', input: {type: 'object', properties: {value: {type: 'string'}}, required: ['value'], additionalProperties: false}},
      metering: {descriptor: {currency: 'USD', source: 'Controlled solution tariff, no real charge', observed_at: '2026-10-09', rates: {jobs: '0.1'}},
        estimate: () => ({jobs: '1'}), measure: result => {
          const receipt = JSON.parse(result.content.parts[0].text);
          return {quantities: {jobs: receipt.units}, evidence: receipt};
        }},
      execute: async (input, call) => {
        await operation.ready();
        const selected = operation.list().find(tool => tool.name === 'helper/process');
        return operation.resolve(selected.selection, selected.definition).execute(input, call);
      }
    }}]};
  }
  async close() {await this.client?.close();}
}`

test('a solution delivers its MCP helper and dependency through exact packages, with shared billing, restart, update and removal', {timeout: 90000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-solution-tooling-')), workspace = join(directory, 'workspace'), state = join(directory, 'state.sqlite')
  await mkdir(workspace)
  const declaration = join(directory, 'assembly.yaml')
  const computer = defaultConfiguration.packages.find(item => item.package.startsWith('berry/local-computer@'))
  assert.ok(computer, 'The distribution selects the Computer used by this witness')
  const version = computer.package.slice('berry/local-computer@'.length)
  await writeFile(declaration, stringify({capabilities: ['machine.state.read'], packages: {"berry/local-computer": {version}}, entry: null,
    permissions: ['machine.state.read'], limits: {calls: 8, steps: 16, concurrency: 2, timeout: 15000}}))
  const assembly = await buildAssembly(declaration)
  const open = async () => {
    const host = await new HostComponents({workspace, state, environment: {}}, undefined, assemblyConfiguration(assembly)).open()
    try {return {host, ...await openAssembly(new FileStore(state), assembly, host, {}, async () => {throw new Error('Unexpected model network')}, host.code,
      new Map(), undefined, '1')}} catch (error) {await host.close(); throw error}
  }
  let owner = await open()
  t.after(async () => {await owner.host.close(); await owner.machine.close(); await rm(directory, {recursive: true, force: true})})
  const admin = () => owner.host.channels(owner.machine).find(channel => channel.name === 'components')!
  const signal = () => AbortSignal.timeout(20000)
  const reopen = async () => {await owner.host.close(); await owner.machine.close(); owner = await open()}
  const release = async (revision: string) => {
    const files = [['entry.mjs', entry.replace("version: 'solution-operation'", `version: 'solution-${revision}'`)], ['server.mjs', server],
      ['operation.mjs', `export const processValue = value => ${JSON.stringify(revision + ':')} + value.toUpperCase();`]]
    const program = buildDirectory({type: 'directory', children: files.sort().map(([name, source]) => ({name: name!, value: {type: 'file', executable: false, blob: Buffer.from(source!).toString('base64')}}))})
    const {memory, root} = importBundle(program)
    const module = memory.put({implementation: 'host-module-v1', program: reference(root), entry: 'entry.mjs', dependencies: ['computer'], capabilities: ['solution.run'], secretUses: ['process'],
      presentation: {name: 'Solution helper', description: 'A solution-owned MCP process and dependency', publisher: 'Fixture', version: revision, family: 'tools'}})
    const bytes = packageBundle(exportBundle(memory, module), {name: 'fixture/solution-tools', version: revision}), source = join(directory, revision + '.bundle')
    await writeFile(source, bytes)
    const acquired = await admin().send({action: 'acquire', source, integrity: 'sha256:' + createHash('sha256').update(bytes).digest('hex')}, signal()) as {package: {id: string; revision: string}}
    await rm(source)
    return {package: acquired.package.id, revision: acquired.package.revision, enabled: true, trusted: true}
  }
  const first = await release('one')
  await admin().send({id: 'solution', version: 0, selection: first}, signal())
  await reopen()
  assert.ok(owner.machine.targets.some(target => target.id === 'solution.run'), JSON.stringify(await admin().read(signal())))
  const snapshot = await admin().read(signal()) as ComponentSnapshot
  await admin().send({action: 'permissions', version: snapshot.permissions.selected.version,
    permissions: [...snapshot.permissions.selected.permissions, 'solution.run']}, signal())
  await reopen()
  const consumer = buildComposition([{path: 'probe.md', content: '---\nname: probe\ndescription: Call solution helper\nlanguage: javascript\ntools: [solution.run]\n---\nexport default (input, tools) => tools["solution.run"](input)'}], 'probe', [], ['solution.run'])
  const invoke = async (root: string) => {
    const id = await owner.machine.invoke(root, 'probe', {value: 'hello'}, {calls: 4, steps: 12, concurrency: 1, deadline: Date.now() + 15000})
    const result = await owner.machine.run(id)
    assert.equal(result.status, 'completed', JSON.stringify(result))
    return {id, result}
  }
  const root = await owner.machine.prepare(consumer, ['solution.run']), target = owner.machine.targets.find(value => value.id === 'solution.run')!
  const original = await invoke(root)
  assert.match(JSON.stringify(original.result), /one:HELLO/)
  assert.equal((await owner.assembly.usage.read() as any).usd, '0.1', 'Normal assembly admission meters the solution operation')
  await reopen()
  assert.deepEqual(owner.machine.targets.find(value => value.id === 'solution.run'), target)
  assert.match(JSON.stringify((await invoke(root)).result), /one:HELLO/)
  const second = await release('two')
  const current = (await admin().read(signal()) as ComponentSnapshot).selections.find(record => record.id === 'solution')!
  const change = {id: 'solution', version: current.version, selection: second}
  const review = await admin().send({...change, dryRun: true}, signal()) as {review: string}
  await admin().send({...change, review: review.review}, signal())
  await reopen()
  assert.notEqual(owner.machine.targets.find(value => value.id === 'solution.run')!.version, target.version)
  assert.deepEqual(await owner.machine.outcome(owner.machine.inspect(original.id).outcome!), original.result)
  const updated = await owner.machine.prepare(consumer, ['solution.run'])
  assert.notEqual(updated, root)
  assert.match(JSON.stringify((await invoke(updated)).result), /two:HELLO/)
  const held = (await admin().read(signal()) as ComponentSnapshot).selections.find(record => record.id === 'solution')!
  const removal = {id: 'solution', version: held.version, selection: null}
  const removeReview = await admin().send({...removal, dryRun: true}, signal()) as {review: string}
  await admin().send({...removal, review: removeReview.review}, signal())
  await reopen()
  assert.equal((await admin().read(signal()) as ComponentSnapshot).selections.find(record => record.id === 'solution')!.selection, null)
  const refused = await owner.machine.invoke(updated, 'probe', {value: 'after removal'}, {calls: 4, steps: 12, concurrency: 1, deadline: Date.now() + 15000})
  assert.notEqual((await owner.machine.run(refused)).status, 'completed', 'Retained unavailable Targets cannot invoke a removed helper')
  assert.deepEqual(await owner.machine.outcome(owner.machine.inspect(original.id).outcome!), original.result)
  assert.equal((await owner.assembly.usage.read() as any).usd, '0.3')
})
