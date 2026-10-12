import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {stringify} from 'yaml'
import {HostComponents} from '../composition/components.ts'
import {assemblyConfiguration, buildAssembly, openAssembly} from '../composition/assembly.ts'
import {MachinePermissions} from '../machine/permissions.ts'
import {buildComposition} from '../native/build.ts'

test('adding a native agent permission preserves existing host Tool Targets and preparations', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-host-delegation-')), workspace = join(root, 'workspace'), state = join(root, 'machine.sqlite')
  await mkdir(workspace)
  const tools = ["machine.service.connect", "machine.service.start", "machine.service.replace", "machine.execution.list", "machine.execution.inspect", "machine.execution.send", 'mail.exchange']
  const path = join(root, 'assembly.yaml')
  await writeFile(path, stringify({packages: {"berry/local-computer": {version: "2"}, "berry/resend": {version: "3", config: [
    {id: 'personal', address: 'fixture@example.com', secret: 'UNAVAILABLE'}]}}, capabilities: [...tools, 'machine.state.read'],
    entry: null, permissions: [...tools], limits: {calls: 32, steps: 64, concurrency: 2, timeout: 30000}}))
  const bytes = await buildAssembly(path), config = assemblyConfiguration(bytes)
  const open = async () => {
    const host = await new HostComponents({workspace, state, environment: {}}, undefined, config).open()
    const {machine} = await openAssembly(state, bytes, host, {}, async () => {throw new Error('No model use in this witness')}, host.code)
    return {host, machine}
  }
  let owner = await open()
  const close = async () => {await owner.host.close(); await owner.machine.close()}
  t.after(async () => {await close(); await rm(root, {recursive: true, force: true})})
  const source = buildComposition([{path: 'use.md', content: `---
name: use
description: Retained host capabilities
language: javascript
tools: [${tools.join(', ')}]
---
export default async (input, tools) => input ? tools[input.tool](input.args) : 'ready'`}], 'use', [], tools)
  const prepared = await owner.machine.prepare(source, tools)
  const original = owner.machine.installations.find(item => item.root === prepared)!.installation
  const permissions = new MachinePermissions(owner.machine.state!), held = await permissions.read()
  await permissions.select(held.version, [...held.permissions, 'machine.state.read'])
  await close(); owner = await open()
  const retained = owner.machine.installations.find(item => item.root === prepared)!
  assert.ok(retained.available, retained.reason)
  assert.deepEqual(retained.installation, original)
  for (const target of original.bindings) assert.ok(owner.machine.hasTarget(target), target.id)
  const limits = () => ({calls: 32, steps: 64, concurrency: 2, deadline: Date.now() + 30000})
  const id = await owner.machine.invoke(prepared, 'use', {tool: "machine.execution.list", args: {}}, limits())
  assert.equal((await owner.machine.run(id)).status, 'completed')
  assert.deepEqual(owner.machine.inspect(id).calls[0]!.target, original.bindings.find(item => item.id === "machine.execution.list"))
  const mail = await owner.machine.invoke(prepared, 'use', {tool: 'mail.exchange', args: {action: 'addresses'}}, limits())
  assert.match(JSON.stringify(await owner.machine.run(mail)), /fixture@example.com/)
  assert.deepEqual(owner.machine.inspect(mail).calls[0]!.target, original.bindings.find(item => item.id === 'mail.exchange'))
  const child = await owner.machine.prepare(buildComposition([{path: 'child.md', content: '---\nname: child\ndescription: A newly privileged recipient\nlanguage: javascript\ntools: [machine.state.read]\n---\nexport default () => "child"'}], 'child', [], ['machine.state.read']), ['machine.state.read'])
  const execution = await owner.machine.invoke(child, 'child', undefined, limits())
  await owner.machine.run(execution)
  const recipient = {root: child, entry: 'child', limits: {calls: 8, steps: 16, concurrency: 1, timeout: 10000}}
  for (const [tool, args] of [
    ["machine.execution.inspect", {execution}],
    ["machine.service.connect", {id: 'must-not-open', recipient}],
    ["machine.service.start", {name: 'must-not-start', command: process.execPath, args: ['-e', 'process.exit(99)'], recipient}],
  ] as const) {
    const refused = await owner.machine.invoke(prepared, 'use', {tool, args}, limits())
    assert.match(JSON.stringify(await owner.machine.run(refused)), /outside the communication grant|exceeds caller resource grants/, tool)
    assert.deepEqual(owner.machine.inspect(refused).calls[0]!.target, original.bindings.find(item => item.id === tool))
  }
  const selected = new MachinePermissions(owner.machine.state!), expanded = await selected.read()
  await selected.select(expanded.version, expanded.permissions.filter(id => id !== "machine.service.connect"))
  await close(); owner = await open()
  assert.equal(owner.machine.installations.find(item => item.root === prepared)!.available, false, 'Revoked delegation is not restored')
})
