import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, writeFile, rm, access} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {fileURLToPath} from 'node:url'
import {createHash, randomUUID} from 'node:crypto'
import {HostComponents} from '../composition/components.ts'
import {buildAssembly, openAssembly} from '../composition/assembly.ts'
import {buildDirectory} from '../adapters/workspace/directory.ts'
import {exportBundle, importBundle} from '../machine/memory/bundle.ts'
import {packageBundle} from '../machine/package.ts'
import {reference} from '../machine/memory/memory.ts'
import {buildComposition} from '../native/build.ts'
import type {Machine} from '../machine/machine.ts'
import type {ComponentSnapshot, ComponentReview} from '../machine/components.ts'

test('a failed acquired update leaves SQLite administration usable and an explicit return restores two exact agents', {timeout: 30000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-component-recovery-')), workspace = join(directory, 'workspace')
  await mkdir(workspace)
  const key = 'berry_recovery_' + randomUUID().replaceAll('-', '_'), artifacts: string[] = []
  const globals = globalThis as unknown as Record<string, unknown>
  globals[key] = artifacts
  let owner: HostComponents | undefined, machine: Machine | undefined
  const close = async () => {await owner?.close(); await machine?.close(); owner = undefined; machine = undefined}
  t.after(async () => {await close(); delete globals[key]; await rm(directory, {recursive: true, force: true})})
  const manifest = join(directory, 'assembly.yaml')
  await writeFile(manifest, "packages: {}\ncapabilities:\n  - machine.state.read\nentry: null\npermissions:\n  - independent.read\nlimits:\n  calls: 8\n  steps: 16\n  concurrency: 2\n  timeout: 10000\n")
  const assembly = await buildAssembly(manifest)
  const open = async () => {
    owner = await new HostComponents({workspace, state: join(directory, 'machine.sqlite'), environment: {}}, undefined, {packages: [], capabilities: ['machine.state.read']}).open()
    machine = (await openAssembly(join(directory, 'machine.sqlite'), assembly, owner, {}, async () => {throw new Error('No network is authorized')}, owner.code)).machine
  }
  const admin = () => owner!.channels(machine!).find(resource => resource.name === 'components')!
  const signal = () => AbortSignal.timeout(15000)
  const snapshot = async () => await admin().read(signal()) as ComponentSnapshot
  const release = async (version: string, broken: boolean) => {
    const source = `import {Component} from './berry-sdk.mjs';
export default class Independent extends Component {
  constructor(host, installation) {super(installation.id); this.label = installation.selection.configuration.label;}
  start() {
    globalThis[${JSON.stringify(key)}].push(import.meta.url);
    ${broken ? 'throw new Error("Controlled activation failure");' : `return {bindings: [{id: 'independent.read', version: 'stable-reader-v1', tool: {
      definition: {name: 'independent.read', description: 'Read a value from the selected independent component'},
      execute: async () => ({isError: false, content: this.label})}}]};`}
  }
}`
    const program = buildDirectory({type: 'directory', children: [{name: 'entry.mjs', value: {type: 'file', executable: false, blob: Buffer.from(source).toString('base64')}}]})
    const {memory, root} = importBundle(program)
    const module = memory.put({implementation: 'host-module-v1', program: reference(root), entry: 'entry.mjs', dependencies: [], capabilities: ['independent.read'],
      presentation: {name: 'Independent Reader', description: 'A controlled separately packaged implementation', publisher: 'Independent Vendor', version, family: 'data'},
      configuration: {type: 'object', properties: {label: {type: 'string'}}, required: ['label'], additionalProperties: false}})
    const bytes = packageBundle(exportBundle(memory, module), {name: 'independent/recovery', version}), path = join(directory, version + '.bundle')
    await writeFile(path, bytes)
    return (await admin().send({action: 'acquire', source: path, integrity: 'sha256:' + createHash('sha256').update(bytes).digest('hex')}, signal()) as unknown as {package: {id: string; revision: string}}).package
  }
  const invoke = async (preparation: string) => {
    const execution = await machine!.invoke(preparation, 'reader', undefined, {calls: 4, steps: 12, concurrency: 1, deadline: Date.now() + 10000})
    return {execution, outcome: await machine!.run(execution)}
  }
  await open()
  const identity = machine!.id, good = await release('1', false)
  const request = {package: good.id, revision: good.revision, enabled: true, trusted: true, configuration: {label: 'Preserved account'}}
  await admin().send({id: 'reader', version: 0, selection: request}, signal())
  await close(); await open()
  assert.equal((await snapshot()).activation.bindings.find(item => item.id === 'reader')?.status, 'ready')
  const bytes = buildComposition([{path: 'reader.md', content: '---\nname: reader\ndescription: Read independently provided data\nlanguage: javascript\ntools: [independent.read]\n---\nexport default (_, tools) => tools["independent.read"]()\n'}], 'reader', [], ['independent.read'])
  const preparation = await machine!.prepare(bytes, ['independent.read'])
  const first = await machine!.selectInstallation('first', 0, preparation), second = await machine!.selectInstallation('second', 0, preparation)
  const completed = await invoke(preparation)
  assert.deepEqual(completed.outcome, {status: 'completed', content: 'Preserved account'})
  await machine!.state!.set('user', 'notes', 0, 'Retained user data')
  const bad = await release('2', true), held = (await snapshot()).selections.find(item => item.id === 'reader')!
  const change = {id: 'reader', version: held.version, selection: {...request, revision: bad.revision}}
  const checked = await admin().send({...change, dryRun: true}, signal()) as unknown as ComponentReview
  assert.deepEqual(checked.applications.map(item => item.id), ['first', 'second'])
  assert.equal(artifacts.length, 1, 'Acquisition and dry-run do not import or start the candidate')
  await admin().send({...change, review: checked.review}, signal())
  await close()
  for (const url of artifacts) await assert.rejects(access(fileURLToPath(new URL('../', url))), {code: 'ENOENT'})
  await open()
  const failed = await snapshot()
  assert.equal(machine!.id, identity)
  assert.equal(failed.activation.bindings.find(item => item.id === 'reader')?.status, 'failed')
  assert.match(failed.activation.bindings.find(item => item.id === 'reader')?.reason ?? '', /Controlled activation failure/)
  assert.deepEqual(machine!.selections, [first, second])
  assert.deepEqual(await machine!.outcome(machine!.inspect(completed.execution).outcome!), completed.outcome)
  assert.equal(machine!.installations.find(item => item.root === preparation)?.available, true)
  assert.match(machine!.installations.find(item => item.root === preparation)?.reason ?? '', /independent.read/)
  assert.match(JSON.stringify((await invoke(preparation)).outcome), /resource_unavailable/)
  const selected = failed.selections.find(item => item.id === 'reader')!
  const restore = {id: 'reader', version: selected.version, selection: request}
  const restoreReview = await admin().send({...restore, dryRun: true}, signal()) as unknown as ComponentReview
  await admin().send({...restore, review: restoreReview.review}, signal())
  await close(); await open()
  assert.deepEqual(machine!.selections, [first, second])
  assert.equal((await machine!.state!.get('user', 'notes')).value, 'Retained user data')
  assert.equal(machine!.installations.find(item => item.root === preparation)?.reason, undefined)
  assert.deepEqual((await invoke(first.preparation!)).outcome, completed.outcome)
  assert.deepEqual((await invoke(second.preparation!)).outcome, completed.outcome)
  assert.deepEqual(await machine!.outcome(machine!.inspect(completed.execution).outcome!), completed.outcome)
  await close()
  assert.equal(artifacts.length, 3, 'Exactly one owner was started per explicit opening; recovery did not start hidden replacements')
  for (const url of artifacts) await assert.rejects(access(fileURLToPath(new URL('../', url))), {code: 'ENOENT'})
})
