import assert from 'node:assert/strict'
import {writeFile} from 'node:fs/promises'
import {dirname, isAbsolute, join} from 'node:path'
import {stringify} from 'yaml'
import {scenario} from '../scenario.ts'
import {HostComponents} from '../../composition/components.ts'
import {assemblyConfiguration, buildAssembly, openAssembly} from '../../composition/assembly.ts'
import {HarnessDiscovery} from '../../composition/harnesses.ts'
import {LocalExecutableSource} from '../../adapters/discovery/locations.ts'
import {ComponentManager} from '../../machine/components.ts'
import {MachinePermissions} from '../../machine/permissions.ts'
import {distribution} from '../../composition/distribution.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {MemoryStore} from '../../adapters/stores/memory.ts'
import {readHarnesses, readHarnessReview} from '../../server/harnesses.ts'
import {buildComposition} from '../../native/build.ts'

export default scenario({id: 'harness-session-inventory', version: '2', boundary: 'api', modelMode: 'live', resources: ['native-harness'],
  timeoutMs: 180000, evidenceBytes: 134217728,
  description: 'Real explicitly selected native account, official bridge and normal harness installation. Read ACP metadata and optionally load one old session from an exact approved cwd; never send a prompt, create a native session or read private storage formats.',
  async run(context) {
    const {profile, executable, nativeHome, cwd, before} = context.input
    assert.ok(['codex', 'claude'].includes(String(profile)))
    for (const path of [executable, nativeHome, cwd]) assert.ok(typeof path === 'string' && isAbsolute(path))
    assert.ok(before === undefined || typeof before === 'string' && Number.isFinite(Date.parse(before)))
    const clock = new SystemClock(), declaration = join(context.workspace, 'assembly.yaml')
    const permissions = ['machine.catalog.read', 'machine.call.read', 'machine.call.send', 'machine.call.cancel', 'machine.user.request',
      'machine.user.terminal', 'machine.user.respond', 'machine.ui.unpublish', 'machine.ui.publish', 'machine.instance.send', 'machine.instance.read', 'machine.instance.state.read', 'machine.instance.state.write', 'machine.execution.list']
    await writeFile(declaration, stringify({packages: {'berry/local-computer': {version: '3', config: {projectRoots: [cwd]}}},
      entry: null, permissions, capabilities: [...permissions], limits: {calls: 64, steps: 256, concurrency: 4, timeout: 150000}}))
    const bytes = await buildAssembly(declaration), configuration = assemblyConfiguration(bytes)
    const environment = {PATH: dirname(String(executable)) + (process.platform === 'win32' ? ';' : ':') + (process.env.PATH ?? ''),
      ...Object.fromEntries(['SystemRoot', 'TEMP', 'TMP', 'APPDATA', 'LOCALAPPDATA'].flatMap(name => process.env[name] ? [[name, process.env[name]!]] : []))}
    let storage = new MemoryStore()
    const open = async () => {
      const components = await new HostComponents({workspace: context.workspace, state: join(context.directory, 'machine.sqlite'), environment}, undefined, configuration, undefined, undefined, undefined, context.log).open()
      const {machine, assembly} = await openAssembly(storage, bytes, components, {}, fetch, components.code, undefined, undefined, undefined, context.log)
      const manager = new ComponentManager(machine.state!, distribution.types.map(type => type.package)), authority = new MachinePermissions(machine.state!)
      const discovery = new HarnessDiscovery(machine, manager, authority, clock, context.workspace, {}, async () => ({
        sources: [new LocalExecutableSource(context.workspace, environment, String(nativeHome))], unavailable: []}))
      return {components, machine, assembly, discovery}
    }
    let owner = await open()
    const close = async () => {await owner.discovery.close(); await owner.components.close(); await owner.machine.close()}
    context.defer('isolated-machine', close)
    context.collect('history', async () => {await context.evidence.save('history.bundle', await owner.machine.export(), 'application/json')})
    const found = readHarnesses(await owner.discovery.send({action: 'refresh'}, context.signal))
    const candidate = found.candidates.find(item => item.path === executable && item.title === (profile === 'codex' ? 'Codex' : 'Claude Code'))
    assert.ok(candidate, 'Exact native runtime must be discovered')
    const review = readHarnessReview(await owner.discovery.send({action: 'review', candidate: candidate.id}, context.signal))
    const receipt = await owner.discovery.send({action: 'add', candidate: candidate.id, review: review.review}, context.signal) as {installation: string}
    await close(); storage = new MemoryStore(await Array.fromAsync(storage.read())); owner = await open()
    const selected = owner.machine.selections.find(item => item.id === receipt.installation)!
    const preparation = owner.machine.installations.find(item => item.root === selected.preparation)!
    const conversation = preparation.installation.connections!['acp.session']!, source = conversation.slice(0, conversation.lastIndexOf('.')), listing = source + '.sessions'
    const program = buildComposition([{path: 'observe.md', content: `---
name: observe
description: Read native metadata and optionally load an old explicitly scoped session without inference.
language: javascript
tools: [${listing}, ${conversation}: {output: true}]
port: {input: false, output: true, limits: {messages: 256, bytes: 1048576, pending: 16}}
---
export default async (input, tools) => {
  let cursor, found, pages = 0, count = 0, capabilities;
  do {
    const page = await tools[${JSON.stringify(listing)}]({operation: 'list', cwd: input.cwd, ...(cursor ? {cursor} : {})});
    capabilities = page.capabilities; count += page.items.length; pages++;
    found = page.items.find(item => item.cwd === input.cwd && (!input.before || item.updatedAt && item.updatedAt < input.before));
    cursor = page.cursor;
    if (!input.before || found) break;
  } while (cursor && pages < 8);
  const opened = found && input.before ? await tools[${JSON.stringify(conversation)}]({operation: 'open', native: found.session, tools: []}) : null;
  return {capabilities, pages, count, remaining: !!cursor, loaded: !!opened, selected: found ?? null, opened};
}`}], 'observe', [], [listing, conversation])
    const root = await owner.machine.prepare(program, [listing, conversation])
    const id = await owner.machine.invoke(root, 'observe', {cwd: String(cwd), ...(before ? {before} : {})}, {calls: 64, steps: 256, concurrency: 4, deadline: context.deadline})
    const outcome = await owner.machine.run(id)
    await context.evidence.json('result', {profile, executable, nativeHome, cwd, requestedLoad: !!before, outcome})
    assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
  },
  graders: [{id: 'official-native-protocol', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<any>('result'), content = result.outcome.content
    return {status: result.outcome.status === 'completed' && content.capabilities.list && content.count > 0
      && (!result.requestedLoad || content.loaded) ? 'pass' : 'fail',
      explanation: 'Real native metadata and optionally old context loading without a prompt. No inference quality, paid continuation or Windows environment claim follows from a Linux run.',
      evidence: ['result', 'history.bundle']}
  }}],
})
