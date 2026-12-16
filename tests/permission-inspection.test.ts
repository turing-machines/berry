import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {SystemClock} from '../adapters/clock/system.ts'
import {Host} from '../host/host.ts'
import {HostStorage} from '../host/host-storage.ts'
import {executionLimits} from '../host/execution-limits.ts'
import {PermissionDenied} from '../runtime/permissions/permissions.ts'

test('a resumed session inspects and exercises only its admitted permissions', {timeout: 20000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-permissions-'))
  const effects: string[] = []
  const open = () => {
    const storage = new HostStorage('local', join(directory, 'history.sqlite'), 65536)
    return Host.open({extensions: [storage], configure: context => ({
      id: 'local', history: context.get(storage), clock: new SystemClock(), identify: randomUUID,
      limits: executionLimits(2, 8192),
      bindings: [
        {id: 'work', imports: {publish: 'publish'}, body: null, executor: {
          async execute(ctx) {
            if (!ctx.resumption) return {continuation: {position: 'publish', state: null}, wait: {operation: 'io.read'}}
            const tools = ctx.operation.list().map(tool => tool.id)
            try {
              const published = await (await ctx.call('publish', null)).wait()
              return {status: 'completed', value: {tools, published}}
            } catch (error) {
              if (!(error instanceof PermissionDenied)) throw error
              return {status: 'completed', value: {tools, refused: true}}
            }
          },
          async release() {},
        }},
        {id: 'publish', body: null, executor: {
          async execute(ctx) {
            effects.push(ctx.sessionId)
            return {status: 'completed', value: 'published'}
          },
          async release() {},
        }},
      ],
    })}, t.signal)
  }

  let host = await open()
  t.after(async () => {try {await host.close()} finally {await rm(directory, {recursive: true, force: true})}})
  const grant = {scope: 'owner', entries: ['work'], deadline: Date.now() + 18000}
  const original = host.runtime.connect({...grant, permissions: ['work']})
  const saved = await original.startSession({binding: 'work', input: null, requestId: 'saved', persist: true})
  await t.waitFor(async () => assert.equal((await original.readSession(saved.sessionId)).status, 'waiting-for-input'), {timeout: 5000})
  await host.close()

  host = await open()
  const current = host.runtime.connect({...grant, permissions: ['work', 'publish']})
  await current.writeSessionInput(saved.sessionId, {value: 'continue', requestId: 'resume'})
  const outcome = (await Array.fromAsync(await current.streamSessionEvents(saved.sessionId, {}, t.signal))).filter(e => e.type !== 'telemetry')
  assert.deepEqual(outcome, [{type: 'outcome', value: {status: 'completed', value: {tools: [], refused: true}}}])
  assert.deepEqual(effects, [])

  const fresh = await current.startSession({binding: 'work', input: null, requestId: 'fresh', persist: true}, undefined, {attach: true})
  await current.writeSessionInput(fresh.sessionId, {value: 'continue', requestId: 'resume'})
  assert.deepEqual((await fresh.attachment!.done).thread.call.outcome, {status: 'completed',
    value: {tools: ['publish'], published: {status: 'completed', value: 'published'}}})
  assert.deepEqual(effects, [fresh.sessionId])
})
