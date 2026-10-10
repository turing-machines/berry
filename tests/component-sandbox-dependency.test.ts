import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {ComponentScope} from '../machine/component.ts'
import {LocalComputerComponent} from '../components/computer/component.ts'
import {LocalComputerResource} from '../components/computer/resource.ts'
import {DockerSandboxResource} from '../components/sandbox/resource.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {TestComponent} from './fixtures/component.ts'

test('Local Computer borrows the activated sandbox from an independent supplier', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-sandbox-supplier-'))
  const input = {image: 'sha256:' + 'a'.repeat(64)}, events: string[] = []
  let boundary: DockerSandboxResource | undefined
  const supplier = new TestComponent('isolation', [], () => {
    events.push('activate sandbox')
    boundary = new DockerSandboxResource('isolation', input, {workspace: directory, environment: {}})
    return {value: {resources: [boundary]}, close: async () => {events.push('release sandbox')}}
  })
  const environment = {CAPTURED: 'original'}
  const host = {clock: new SystemClock(), environment: {...environment}, state: join(directory, 'state'), sandbox: input}
  const computer = new LocalComputerComponent(host, {id: 'computer', version: 0, selection: null}, new Map([['docker-process-sandbox-v1', supplier]]))
  host.environment.CAPTURED = 'changed after construction'
  const scope = new ComponentScope([computer])
  t.after(async () => {await scope.close(); await rm(directory, {recursive: true, force: true})})
  assert.equal(boundary, undefined, 'Constructing a consumer neither opens nor reads its supplier')
  await scope.open()
  const resource = scope.get(computer).resources![0] as LocalComputerResource
  const expected = new LocalComputerResource('computer', environment, host.clock, undefined, boundary, host.state + '.processes')
  assert.equal(resource.identity, expected.identity, 'Moving construction preserves the exact scope identity')
  assert.equal(resource.version, expected.version)
  await expected.close()
  const close = resource.close.bind(resource)
  resource.close = async () => {events.push('release computer'); await close()}
  await scope.close()
  assert.deepEqual(events, ['activate sandbox', 'release computer', 'release sandbox'])
})

for (const supplied of ['missing', 'foreign', 'ambiguous'] as const) test(`Local Computer refuses a ${supplied} selected sandbox without opening an unconstrained computer`, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-sandbox-refusal-'))
  const input = {image: 'sha256:' + 'a'.repeat(64)}
  const boundary = new DockerSandboxResource(supplied === 'foreign' ? 'another' : 'isolation', input, {workspace: directory, environment: {}})
  const supplier = new TestComponent('isolation', [], () => ({value: {resources: supplied === 'missing' ? [] : supplied === 'ambiguous' ? [boundary, boundary] : [boundary]}}))
  const computer = new LocalComputerComponent({clock: new SystemClock(), environment: {}, state: join(directory, 'state')},
    {id: 'computer', version: 0, selection: null}, new Map([['docker-process-sandbox-v1', supplier]]))
  const scope = new ComponentScope([computer])
  t.after(async () => {await scope.close(); await rm(directory, {recursive: true, force: true})})
  await assert.rejects(scope.activate(computer), /exactly one owned sandbox resource/)
  assert.throws(() => scope.get(computer), /unavailable/)
})
