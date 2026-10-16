import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {compose} from '../composition/compose.ts'
import {compositionLoader} from '../composition/native.ts'
import {Hosting} from '../composition/hosting.ts'
import {HttpServiceDriver, web} from '../composition/http-service.ts'
import {retainDelegatedBindings} from '../composition/delegated-bindings.ts'
import {ProcessServiceDriver, native, processIOBytes} from '../components/computer/service.ts'
import {LocalComputerResource} from '../components/computer/resource.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {buildComposition} from '../native/build.ts'
import {targetOf, type Binding} from '../machine/control/step.ts'
import {address} from '../machine/memory/value.ts'
import type {CompositionLoader} from '../machine/installations.ts'

// An installed agent pins the exact Targets of the service Tools it was
// prepared with. The earlier driver identities hashed their Tool text; the
// serve driver's was never retained as a preimage, but the agent's own serve
// Target still names it. After the contracts change, the agent stays available.
test('an installed agent prepared against the predecessor service identities keeps its start, serve and replace Targets', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-contract-succession-')), clock = new SystemClock(), code = new JavaScript()
  const workspace = new Workspace(root), computer = new LocalComputerResource('computer', {PATH: process.env.PATH ?? ''}, clock, undefined, undefined, join(root, 'owners'))
  t.after(async () => {await computer.close(); await workspace.close(); await code.close(); await rm(root, {recursive: true, force: true})})
  const tools = ['machine.service.start', 'machine.service.serve', 'machine.service.replace', 'machine.service.stop']
  const source = buildComposition([{path: 'use.md', content: `---
name: use
description: Retained service Tools
language: javascript
tools: [${tools.join(', ')}]
---
export default async (input, tools) => input ? tools[input.tool](input.args) : 'ready'`}], 'use', [], tools)
  let store = new MemoryStore()
  const open = async (predecessor: boolean) => {
    let hosting!: Hosting, retained = new Map<string, Binding>()
    // As the assembly does: a preparation's pinned Targets are served by the
    // bindings retained for them.
    const loader = compositionLoader(new ModelCatalog([]), tools, code)
    const load: CompositionLoader = (read, root, permissions, resources, expected, ...rest) => loader(read, root, permissions,
      resources.map(binding => retained.get(address(expected?.find(target => target.id === binding.id) ?? null)) ?? binding), expected, ...rest)
    load.describe = loader.describe; load.inspect = loader.inspect
    const machine = await compose(store, async machine => {
      // The earlier release: the same implementations under the identities
      // that hashed their Tool text.
      const http = new HttpServiceDriver(machine, clock, predecessor ? {implementation: 'http-service-v1', definition: web, authority: 'admitted-exports'} : undefined)
      const process = new ProcessServiceDriver(machine, clock, workspace, computer, tools, predecessor ? {implementation: 'process-service-v2', workspace: workspace.version,
        computer: computer.version, durable: computer.durable, grants: tools, authority: 'admitted-recipient', bytes: processIOBytes, inputBytes: processIOBytes,
        diagnostics: 1024, io: true, definition: native} : undefined)
      hosting = new Hosting(machine, clock, [http, process], tools)
      retained = await retainDelegatedBindings(machine, tools, hosting.delegated, value => hosting.grantsOf(machine, value))
      return hosting.bindings
    }, 2, {load})
    return {machine, hosting}
  }
  const first = await open(true)
  const prepared = await first.machine.prepare(source, tools)
  const original = first.machine.installations.find(item => item.root === prepared)!.installation
  const pinned = (id: string) => original.bindings.find(target => target.id === id)!
  await first.hosting.close(); await first.machine.close()
  store = new MemoryStore(await Array.fromAsync(store.read()))
  const next = await open(false)
  t.after(async () => {await next.hosting.close(); await next.machine.close()})
  const current = (id: string) => next.hosting.bindings.find(binding => binding.id === id)!
  for (const id of ['machine.service.start', 'machine.service.serve', 'machine.service.replace']) assert.notEqual(address(targetOf(current(id))), address(pinned(id)), `${id} changed its identity`)
  const retained = next.machine.installations.find(item => item.root === prepared)!
  assert.ok(retained.available, retained.reason)
  assert.deepEqual(retained.installation, original)
})
