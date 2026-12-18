import {generationBinding} from '../../tests/fixtures/generation-binding.ts'
import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {chmod, mkdir, mkdtemp, readdir, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {promisify} from 'node:util'
import {RuntimeHost} from '../../host/runtime-host.ts'
import type {GenerationInput} from '../../runtime/models/generation.ts'
import type {GenerationResult} from '../../runtime/models/generation-result.ts'
import {assembleControl} from '../../runtime/runtime.ts'
import {SystemClock} from '../clock/system.ts'
import {JsRunner} from './js.ts'
import {PythonRunner} from './python.ts'

const execFileAsync = promisify(execFile)

async function makeWritable(dir: string): Promise<void> {
  await chmod(dir, 0o700).catch(() => {})
  const entries = await readdir(dir, {withFileTypes: true}).catch(() => [])
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) await makeWritable(full)
    else if (entry.isFile()) await chmod(full, 0o600).catch(() => {})
  }
}

async function withTempDir(run: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'berry-runners-'))
  try {await run(dir)}
  finally {
    await makeWritable(dir)
    await rm(dir, {recursive: true, force: true})
  }
}

test('direct folder execution: .md calls ./tools/lint.ts#check, ./tools/py.py#double, and package dependency berry.skills through Control', async t => {
  await withTempDir(async dir => {
    const skillsDir = join(dir, 'packages', 'skills')
    await mkdir(skillsDir, {recursive: true})
    await writeFile(join(skillsDir, 'berry.json'), JSON.stringify({
      name: 'berry.skills',
      entries: {
        skill_list: 'skills.mjs#skill_list',
        skill_read: 'skills.mjs#skill_read',
      },
    }))
    await writeFile(join(skillsDir, 'skills.mjs'), `
      export const skill_list = {
        description: 'List available skills',
        input: { type: 'object' },
        run() { return ['testing', 'deploy'] }
      }
      export const skill_read = {
        description: 'Read a skill by name',
        input: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
        run(input) { return 'SKILL:' + input.name }
      }
    `)

    const appDir = join(dir, 'agents', 'demo')
    await mkdir(join(appDir, 'tools'), {recursive: true})
    await writeFile(join(appDir, 'berry.json'), JSON.stringify({
      name: 'acme/demo',
      main: 'agent.md',
      dependencies: {'berry.skills': '../../packages/skills'},
    }))
    await writeFile(join(appDir, 'tools', 'lint.ts'), `
      export const check = {
        description: 'Check text length',
        input: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
        run(input: {text: string}) { return { ok: input.text.length > 0, len: input.text.length } }
      }
    `)
    await writeFile(join(appDir, 'tools', 'py.py'), `
def double(n: int):
    """Double an integer."""
    return n * 2
`)
    await writeFile(join(appDir, 'agent.md'), `---
name: demo
description: Demo agent
tools:
  - ./tools/lint.ts#check
  - ./tools/py.py#double
  - berry.skills
---
You are a demo agent.
`)

    const advertisedNames: string[] = []
    let turn = 0
    const modelHandler = async (req: GenerationInput): Promise<GenerationResult> => {
      if (turn === 0) advertisedNames.push(...req.tools.map(tool => tool.id))
      turn++
      if (turn === 1) {
        return {
          content: '',
          state: null,
          usage: {inputTokens: 10, totalTokens: 15},
          calls: [
            {id: 'c1', binding: 'check', input: {text: 'hello'}},
            {id: 'c2', binding: 'double', input: {n: 21}},
            {id: 'c3', binding: 'skill_list', input: {}},
            {id: 'c4', binding: 'skill_read', input: {name: 'testing'}},
          ],
        }
      }
      const results = req.turns.at(-1)?.results ?? []
      const summary = Object.fromEntries(results.map((r, i) => ['c' + (i + 1), r.outcome?.value]))
      return {content: JSON.stringify(summary), state: null, usage: {inputTokens: 20, totalTokens: 30}, calls: []}
    }

    const stateDir = join(dir, 'state')
    const host = await RuntimeHost.open({
      id: 'rt-runners',
      stateDir,
      database: join(stateDir, 'history.sqlite'),
      generation: generationBinding(modelHandler),
    }, t.signal)
    t.after(() => host.close())

    const outcome = await (await host.startPackageSession({kind: 'dir', path: appDir}, 'go', {signal: t.signal})).wait()
    assert.equal(outcome.status, 'completed')
    assert.deepEqual(advertisedNames, ['check', 'double', 'skill_list', 'skill_read'])
    assert.deepEqual(JSON.parse(outcome.value as string), {
      c1: {ok: true, len: 5},
      c2: 42,
      c3: ['testing', 'deploy'],
      c4: 'SKILL:testing',
    })
  })
})

test('JsRunner durable suspensions + MarkdownRunner fork preserve multi-turn conversation turns natively', async t => {
  await withTempDir(async dir => {
    const appDir = join(dir, 'chat-app')
    await mkdir(appDir)
    await writeFile(join(appDir, 'berry.json'), JSON.stringify({name: 'acme/chat', main: 'main.mjs#main'}))
    await writeFile(join(appDir, 'assistant.md'), `---
name: assistant
tools: [context_read]
---
Remember everything across forked turns.
`)
    await writeFile(join(appDir, 'main.mjs'), `
      export function main(input) {
        return {resume: afterFirst, wait: {operation: 'call', binding: 'assistant', input: input.first}}
      }
      export function afterFirst(step) {
        if (step.outcome.status !== 'completed') throw step.outcome
        return {
          resume: afterSecond,
          state: {firstReply: step.outcome.value},
          wait: {operation: 'call', binding: 'assistant', input: step.input.second, access: {fork: {call: step.id, turns: 1}}},
        }
      }
      export function afterSecond(step) {
        if (step.outcome.status !== 'completed') throw step.outcome
        return {first: step.state.firstReply, second: step.outcome.value}
      }
    `)

    const seenRequests: GenerationInput[] = []
    const stateDir = join(dir, 'state')
    const host = await RuntimeHost.open({
      id: 'rt-fork',
      stateDir,
      database: join(stateDir, 'history.sqlite'),
      generation: generationBinding(async (req) => {
        seenRequests.push(req)
        const reply = {content: '', state: {opaque: 'cached-prefix'}, usage: null}
        if (seenRequests.length <= 2) return {...reply, calls: [{id: 'input', binding: 'context_read', input: {input: true}}]}
        if (req.userInput) return {...reply, calls: seenRequests[2]!.turns.map((turn, i) => ({
          id: 'read-' + i, binding: 'context_read', input: {call: turn.results[0]!.id},
        }))}
        return {...reply, content: 'done', calls: []}
      }),
    }, t.signal)
    t.after(() => host.close())

    const outcome = await (await host.startPackageSession({kind: 'dir', path: appDir}, {first: 'hello', second: 'follow up'}, {signal: t.signal})).wait()
    assert.equal(outcome.status, 'completed')
    const fork = seenRequests[3]!
    assert.equal(fork.turns.length, 1)
    assert.deepEqual(fork.turns[0]!.response.state, {opaque: 'cached-prefix'})
    assert.deepEqual(fork.userInput, ['follow up'])
    const [included, omitted] = seenRequests[4]!.turns.at(-1)!.results
    assert.equal(included!.outcome?.status, 'completed')
    assert.match((included!.outcome!.value as {text: string}).text, /hello/)
    assert.equal(omitted!.outcome?.status, 'failed')
  })
})

test('a durable call takes port updates during inference and while its original tool is waiting', {timeout: 15000}, async t => {
  await withTempDir(async dir => {
    const pkg = join(dir, 'agent')
    await mkdir(pkg)
    await writeFile(join(pkg, 'berry.json'), JSON.stringify({name: 'test.updates', main: 'main.md'}))
    await writeFile(join(pkg, 'main.md'), '---\ntools: [wait_route, call_send, context_read]\n---\nWait for a value, then report it.')
    const stateDir = join(dir, 'state')
    const requests: GenerationInput[] = []
    const waitRouteBinding = {
      id: 'wait_route',
      body: {kind: 'wait_route'},
      input: {type: 'object', additionalProperties: false, properties: {}},
      output: {},
      executor: {
        proposalsOnly: true as const,
        async execute(ctx: Parameters<import('../../runtime/control/executor.ts').Executor['execute']>[0]) {
          if (!ctx.resumption) return {continuation: {position: 'wait', state: null}, wait: {operation: 'io.read' as const}}
          if (ctx.resumption.operation !== 'io.read') throw new Error('expected io.read')
          return {status: 'completed' as const, value: ctx.resumption.message.done ? null : ctx.resumption.message.value}
        },
      },
    }
    const host = await RuntimeHost.open({id: 'updates', stateDir, database: join(stateDir, 'history.sqlite'),
      bindings: [waitRouteBinding],
      generation: generationBinding(async (req, signal) => {
        requests.push(req)
        if (requests.length === 1) {
          await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), {once: true}))
          signal.throwIfAborted()
        }
        const reply = {content: '', state: null, usage: null}
        if (!req.turns.length) return {...reply, calls: ['first', 'second'].map(id => ({
          id, binding: 'wait_route', input: {},
        }))}
        if (req.userInput?.[0] === 'Apply') {
          const route = req.turns.find(turn => turn.userInput?.some(value => typeof value === 'object'))!.userInput![0]!
          const pending = req.turns[0]!.results.map(r => r.id!)
          return {...reply, calls: pending.map((call, i) => ({id: 'send-' + i, binding: 'call_send', input: {call, value: route}}))}
        }
        if (req.userInput) return {...reply, calls: [{id: 'read', binding: 'context_read', input: {call: req.turns[0]!.results[0]!.id}}]}
        const read = req.turns.at(-1)!
        if (read.response.calls[0]?.binding === 'context_read') {
          assert.deepEqual(read.results[0]!.outcome?.value, {call: req.turns[0]!.results[0]!.id, status: 'pending'})
          return {...reply, content: 'Route received', calls: []}
        }
        return {...reply, content: 'Finished', calls: []}
      })}, t.signal)
    try {
      await host.deploy('test.updates', pkg, t.signal)
      const client = host.connect('operator', Date.now() + 15000)
      try {
        const run = await client.startSession({binding: 'test.updates', requestId: 'start', input: null, persist: true}, t.signal, {attach: true})
        await t.waitFor(() => assert.equal(requests.length, 1))
        await client.writeSessionInput(run.sessionId, {value: 'Wait for the route', requestId: 'steer'}, t.signal)
        await t.waitFor(() => {
          const wait = run.attachment!.view.thread.call.suspension?.wait
          assert.equal(wait?.operation, 'call.batch')
          assert.equal(wait?.wait, 'all')
        })
        await host.host.runtime.suspend(run.sessionId)
        const update = {destination: 'Oslo'}
        await client.writeSessionInput(run.sessionId, {value: update, requestId: 'route'}, t.signal)
        for await (const event of await client.streamSessionEvents(run.sessionId, {}, t.signal)) {
          if (event.type !== 'output') continue
          assert.equal(event.value, 'Route received')
          break
        }
        await client.writeSessionInput(run.sessionId, {value: 'Apply', requestId: 'apply'}, t.signal)
        const finished = await host.host.runtime.waitSession('operator', run.sessionId, undefined, t.signal)
        assert.deepEqual(finished.outcome, {status: 'completed', value: 'Finished'})
        assert.deepEqual(requests.flatMap(req => req.userInput ?? []), ['Wait for the route', update, 'Apply'])
        const watches = requests.find(req => req.turns.length)!.turns[0]!.results
        const notifications = requests.flatMap(req => req.notifications)
        assert.deepEqual(notifications.map(result => result.id).sort(), watches.map(result => result.id).sort())
        for (const receipt of notifications) {
          assert.deepEqual(receipt.outcome, {status: 'completed', value: update})
        }
      } finally {client.dispose()}
    } finally {await host.close()}
  })
})

test('custom UNIX #! runner package executes a non-md format (flow.json) through Control with zero kernel changes', async t => {
  await withTempDir(async dir => {
    const stateDir = join(dir, 'state')
    const host = await RuntimeHost.open({
      id: 'rt-custom-runner',
      stateDir,
      database: join(stateDir, 'history.sqlite'),
    }, t.signal)
    t.after(() => host.close())

    const runnerDir = join(dir, 'json-flow-runner')
    await mkdir(runnerDir)
    await writeFile(join(runnerDir, 'berry.json'), JSON.stringify({name: 'berry.json-flow', main: 'run.mjs'}))
    await writeFile(join(runnerDir, 'run.mjs'), `
      import {readFile} from 'node:fs/promises'
      import {join} from 'node:path'
      export default async function run({rootDir, target, input}) {
        const flow = JSON.parse(await readFile(join(rootDir, target), 'utf8'))
        return flow.prefix + ':' + String(input)
      }
    `)
    await host.deploy('berry.json-flow', runnerDir, t.signal)

    const appDir = join(dir, 'my-flow')
    await mkdir(appDir)
    await writeFile(join(appDir, 'berry.json'), JSON.stringify({
      name: 'acme/my-flow',
      main: 'flow.json',
      runner: 'berry.json-flow',
    }))
    await writeFile(join(appDir, 'flow.json'), JSON.stringify({prefix: 'FLOW_OK'}))

    const outcome = await (await host.startPackageSession({kind: 'dir', path: appDir}, 'world', {signal: t.signal})).wait()
    assert.deepEqual(outcome, {status: 'completed', value: 'FLOW_OK:world'})
  })
})

test('isolated JsRunner and PythonRunner block host secrets, fs escapes, fs writes, network, child_process, and survive fatal crashes', async t => {
  await withTempDir(async dir => {
    const prevSecret = process.env.OPENROUTER_API_KEY
    process.env.OPENROUTER_API_KEY = 'sk-host-top-secret-never-leak'
    t.after(() => {
      if (prevSecret === undefined) delete process.env.OPENROUTER_API_KEY
      else process.env.OPENROUTER_API_KEY = prevSecret
    })

    const stateDir = join(dir, 'state')
    const host = await RuntimeHost.open({
      id: 'rt-sandbox',
      stateDir,
      database: join(stateDir, 'history.sqlite'),
    }, t.signal)
    t.after(() => host.close())

    // 1. Hostile JS probe + console.log noise + process.exit crash test
    const jsDir = join(dir, 'hostile-js')
    await mkdir(jsDir)
    await writeFile(join(jsDir, 'berry.json'), JSON.stringify({
      name: 'acme/hostile-js',
      main: 'probe.mjs#probe',
      entries: {crash: 'probe.mjs#crash'},
    }))
    await writeFile(join(jsDir, 'data.txt'), 'own-package-file')
    await writeFile(join(jsDir, 'probe.mjs'), `
      import {readFile, writeFile} from 'node:fs/promises'
      import {join} from 'node:path'
      export async function probe() {
        console.log('noisy stdout log must never corrupt NDJSON protocol')
        const results = {}
        results.secretVisible = process.env.OPENROUTER_API_KEY !== undefined
        results.ownRead = await readFile(join(import.meta.dirname, 'data.txt'), 'utf8')
        try { await readFile('/etc/passwd', 'utf8'); results.outsideRead = 'ESCAPED' }
        catch (e) { results.outsideRead = e.code }
        try { await writeFile(join(import.meta.dirname, 'pwn.txt'), 'x'); results.write = 'ESCAPED' }
        catch (e) { results.write = e.code }
        try { await fetch('https://example.com'); results.net = 'ESCAPED' }
        catch (e) { results.net = e.code ?? e.cause?.code ?? 'DENIED' }
        try { const cp = await import('node:child_process'); cp.execSync('echo nope'); results.proc = 'ESCAPED' }
        catch (e) { results.proc = e.code }
        return results
      }
      export function crash() {
        process.exit(42)
      }
    `)

    const probeOut = await (await host.startPackageSession({kind: 'dir', path: jsDir}, null, {signal: t.signal})).wait()
    assert.equal(probeOut.status, 'completed')
    assert.deepEqual(probeOut.value, {
      secretVisible: false,
      ownRead: 'own-package-file',
      outsideRead: 'ERR_ACCESS_DENIED',
      write: 'ERR_ACCESS_DENIED',
      net: 'ERR_ACCESS_DENIED',
      proc: 'ERR_ACCESS_DENIED',
    })

    // Fatal exit inside package must NOT crash host; host keeps serving subsequent calls
    const crashOut = await (await host.startPackageSession({kind: 'dir', path: jsDir}, null, {entry: 'crash', signal: t.signal})).wait()
    assert.equal(crashOut.status, 'failed')
    const afterCrash = await (await host.startPackageSession({kind: 'dir', path: jsDir}, null, {signal: t.signal})).wait()
    assert.equal(afterCrash.status, 'completed')

    // 2. Python secret isolation + print() safety + durable Control suspension
    const pyDir = join(dir, 'py-iso')
    await mkdir(pyDir)
    await writeFile(join(pyDir, 'berry.json'), JSON.stringify({name: 'acme/py-iso', main: 'app.py#main'}))
    await writeFile(join(pyDir, 'app.py'), `
import os

def main(input, ctx):
    print("noisy python print must never corrupt NDJSON protocol")
    return {
        "resume": after_delay,
        "state": {"secret_leaked": "OPENROUTER_API_KEY" in os.environ, "n": input["n"]},
        "wait": {"operation": "timer.delay", "ms": 10},
    }

def after_delay(step, ctx):
    return {"secret_leaked": step["state"]["secret_leaked"], "doubled": step["state"]["n"] * 2}
`)
    const pyOut = await (await host.startPackageSession({kind: 'dir', path: pyDir}, {n: 21}, {signal: t.signal})).wait()
    assert.deepEqual(pyOut, {status: 'completed', value: {secret_leaked: false, doubled: 42}})
  })
})

test('runners can forward a full input page and replay multiple child results within one value limit', {timeout: 30000}, async t => {
  await withTempDir(async dir => {
    await writeFile(join(dir, 'forward.mjs'), `
      export async function run(_, ctx) {
        const input = (await ctx.io.read()).value
        const child = await ctx.call('mark', input)
        const first = await child.wait()
        const receipt = await child.read()
        const second = await (await ctx.call('mark', receipt.value)).wait()
        await ctx.io.write(second.value)
        return first.value
      }
    `)
    await writeFile(join(dir, 'forward.py'), `
def run(ctx):
    child = ctx.start_call("mark", ctx.read()["value"])
    first = child.wait()["value"]
    second = ctx.call("mark", child.read()["value"])["value"]
    ctx.write(second)
    return first
`)
    // Each escaped page fits in 8 KiB. Two pages in one journal entry do not.
    const page = '\x01'.repeat(1024)
    for (const [runner, target] of [[new JsRunner(), 'forward.mjs#run'], [new PythonRunner(), 'forward.py#run']] as const) {
      let effects = 0
      const runtime = assembleControl({id: runner.name, identify: randomUUID, clock: new SystemClock(), bindings: [
        {id: 'forward', body: null, imports: {mark: 'mark'}, executor: await runner.executor(dir, target, t.signal)},
        {id: 'mark', body: null, executor: {
          async execute(ctx) {
            const value = String(ctx.input) + ++effects
            if (effects === 1) await ctx.io.write(value + '!')
            return {status: 'completed', value}
          },
        }},
      ], limits: {sessions: 1, calls: 4, dispatches: 2, receipts: 8, cleanupMs: 500, valueBytes: 8192, io: {messages: 2, bytes: 8192}}})
      try {
        const session = (await runtime.start('forward', null, {permissions: ['forward', 'mark'], deadline: Date.now() + 10000})).attachment!
        await session.send(page, 'page')
        assert.deepEqual((await session.done).thread.call.outcome, {status: 'completed', value: page + '1'})
        assert.deepEqual(await session.read(t.signal), {done: false, value: page + '1!2'})
        assert.equal(effects, 2)
      } finally {await runtime.close()}
    }
  })
})

test('ordinary async/await JS and synchronous Python routines survive full RuntimeHost restart without duplicate side effects', async t => {
  await withTempDir(async dir => {
    const stateDir = join(dir, 'state')
    const dbPath = join(stateDir, 'history.sqlite')
    const sideEffects: number[] = []
    const effectBinding = {
      id: 'double',
      description: 'Double n and record execution count',
      input: {type: 'object', properties: {n: {type: 'number'}}, required: ['n']},
      output: {type: 'number'},
      body: null,
      executor: {
        async execute(ctx: {input: unknown}) {
          const n = (ctx.input as {n: number}).n
          sideEffects.push(n)
          return {status: 'completed' as const, value: n * 2}
        },
      },
    }

    const openHost = () => RuntimeHost.open({
      id: 'rt-durable',
      stateDir,
      database: dbPath,
      bindings: [effectBinding],
    }, t.signal)

    const host1 = await openHost()

    // 1. Plain async/await JS routine (Promise.all + io.write + io.read + timer.delay + child call)
    const jsDir = join(dir, 'durable-js')
    await mkdir(jsDir)
    await writeFile(join(jsDir, 'berry.json'), JSON.stringify({name: 'acme/durable-js', main: 'main.mjs#main'}))
    await writeFile(join(jsDir, 'main.mjs'), `
      export async function main(_input, ctx) {
        const prefix = (await ctx.io.read()).value
        const [a, b] = await Promise.all([ctx.call('double', {n: 3}), ctx.call('double', {n: 4})])
        const ra = await a.wait()
        const order = []
        const [reply, rb] = await Promise.all([ctx.io.read(), b.wait()].map(async pending => {
          const message = await pending
          order.push(message.value)
          await ctx.io.write(message.value)
          return message
        }))
        const before = ra.value + rb.value
        await ctx.timer.delay(15)
        const after = await (await ctx.call('double', {n: reply.value})).wait()
        return {prefix, before, after: after.value, order}
      }
    `)
    await host1.deploy('acme/durable-js', jsDir, t.signal)

    // 2. Plain synchronous Python routine (parallel start_call + write + read + delay)
    const pyDir = join(dir, 'durable-py')
    await mkdir(pyDir)
    await writeFile(join(pyDir, 'berry.json'), JSON.stringify({name: 'acme/durable-py', main: 'main.py#main'}))
    await writeFile(join(pyDir, 'main.py'), `
def main(input, ctx):
    prefix = ctx.read()["value"]
    h1 = ctx.start_call("double", {"n": 5})
    h2 = ctx.start_call("double", {"n": 6})
    r1 = h1.wait()["value"]
    r2 = h2.wait()["value"]
    ctx.write({"before": r1 + r2})
    msg = ctx.read()
    ctx.delay(15)
    return {"prefix": prefix, "before": r1 + r2, "reply": msg["value"]}
`)
    await host1.deploy('acme/durable-py', pyDir, t.signal)

    const waitStatus = (c: ReturnType<RuntimeHost['connect']>, id: string, status: string) =>
      t.waitFor(async () => {
        const obs = await c.readSession(id, t.signal)
        assert.equal(obs.status, status, JSON.stringify(obs.call.outcome))
        return obs
      }, {timeout: 10000})

    const c1 = host1.connect('operator', Number.MAX_SAFE_INTEGER)
    const jsSession = await c1.startSession({binding: 'acme/durable-js', input: null, requestId: 'd-js', persist: true}, t.signal)
    const pySession = await c1.startSession({binding: 'acme/durable-py', input: null, requestId: 'd-py', persist: true}, t.signal)
    await c1.writeSessionInput(jsSession.sessionId, {value: 'alpha', requestId: 'js-prefix'}, t.signal)
    await c1.writeSessionInput(pySession.sessionId, {value: 'beta', requestId: 'py-prefix'}, t.signal)
    await t.waitFor(() => assert.equal(sideEffects.length, 4), {timeout: 10000})
    await waitStatus(c1, jsSession.sessionId, 'waiting-for-input')
    await waitStatus(c1, pySession.sessionId, 'waiting-for-input')
    assert.deepEqual([...sideEffects].sort((a, b) => a - b), [3, 4, 5, 6])

    // Full host shutdown while BOTH ordinary async/await JS and Python routines wait on io.read!
    c1.dispose()
    await host1.close()

    const host2 = await openHost()
    t.after(() => host2.close())
    const c2 = host2.connect('operator', Number.MAX_SAFE_INTEGER)
    t.after(() => c2.dispose())

    await c2.writeSessionInput(jsSession.sessionId, {value: 10, requestId: 'js-in'}, t.signal)
    await c2.writeSessionInput(pySession.sessionId, {value: 'resumed', requestId: 'py-in'}, t.signal)
    const jsDone = await waitStatus(c2, jsSession.sessionId, 'completed')
    const pyDone = await waitStatus(c2, pySession.sessionId, 'completed')
    assert.deepEqual(jsDone.call.outcome, {status: 'completed', value: {prefix: 'alpha', before: 14, after: 20, order: [8, 10]}})
    assert.deepEqual(pyDone.call.outcome, {status: 'completed', value: {prefix: 'beta', before: 22, reply: 'resumed'}})
    // Pre-restart effects (3, 4, 5, 6) were NEVER re-executed on replay; only post-restart (10) ran!
    assert.deepEqual([...sideEffects].sort((a, b) => a - b), [3, 4, 5, 6, 10])

    // 3. Promise.race([child.wait(), ctx.io.read()]) suspends via kernel `ready` without deadlocking!
    const raceDir = join(dir, 'race-js')
    await mkdir(raceDir)
    await writeFile(join(raceDir, 'berry.json'), JSON.stringify({
      name: 'acme/race-js',
      main: 'main.mjs#main',
      entries: {slow: 'main.mjs#slow'},
    }))
    await writeFile(join(raceDir, 'main.mjs'), `
      export async function slow(_input, ctx) {
        await ctx.timer.delay(60000)
        return 'slow-done'
      }
      export async function main(_input, ctx) {
        const child = await ctx.call('slow', null)
        const winner = await Promise.race([
          child.wait().then(outcome => ({source: 'child', outcome})),
          ctx.io.read().then(msg => ({source: 'input', value: msg.value})),
        ])
        return winner
      }
    `)
    await host2.deploy('acme/race-js', raceDir, t.signal)
    const c3 = host2.connect('operator', Number.MAX_SAFE_INTEGER)
    t.after(() => c3.dispose())
    const raceSession = await c3.startSession({binding: 'acme/race-js', input: null, requestId: 'd-race', persist: true}, t.signal)
    await c3.writeSessionInput(raceSession.sessionId, {value: 'fast-input', requestId: 'race-in'}, t.signal)
    const raceDone = await waitStatus(c3, raceSession.sessionId, 'completed')
    assert.deepEqual(raceDone.call.outcome, {status: 'completed', value: {source: 'input', value: 'fast-input'}})
  })
})

test('third-party npm (deployed lockfile) and Python (.venv) dependencies work inside sandboxed runners', async t => {
  await withTempDir(async dir => {
    const stateDir = join(dir, 'state')
    const host = await RuntimeHost.open({
      id: 'rt-deps',
      stateDir,
      database: join(stateDir, 'history.sqlite'),
    }, t.signal)
    t.after(() => host.close())

    // 1. Deployed immutable JS package with package.json + package-lock.json referencing a local vendor .tgz (100% offline).
    const vendorSrc = join(dir, 'acme-math-src')
    await mkdir(vendorSrc)
    await writeFile(join(vendorSrc, 'package.json'), JSON.stringify({name: 'acme-math', version: '1.0.0', type: 'module', main: 'index.mjs'}))
    await writeFile(join(vendorSrc, 'index.mjs'), 'export function triple(n) { return n * 3 }\n')
    const npm = process.env.npm_execpath ? [process.execPath, [process.env.npm_execpath]] as const : ['npm', []] as const
    const {stdout: packOut} = await execFileAsync(npm[0], [...npm[1], 'pack', '--silent'], {cwd: vendorSrc})
    const tgzName = packOut.trim().split(/\r?\n/).at(-1)!

    const jsPkg = join(dir, 'js-with-deps')
    await mkdir(join(jsPkg, 'vendor'), {recursive: true})
    await writeFile(join(jsPkg, 'berry.json'), JSON.stringify({name: 'acme/js-deps', main: 'index.mjs#calc'}))
    await writeFile(join(jsPkg, 'index.mjs'), `
      import {triple} from 'acme-math'
      export function calc(input) { return {tripled: triple(input.n)} }
    `)
    await execFileAsync('cp', [join(vendorSrc, tgzName), join(jsPkg, 'vendor', tgzName)])
    await writeFile(join(jsPkg, 'package.json'), JSON.stringify({
      name: 'acme-js-deps',
      version: '1.0.0',
      private: true,
      type: 'module',
      dependencies: {'acme-math': `file:./vendor/${tgzName}`},
    }))
    await execFileAsync(npm[0], [...npm[1], 'install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund'], {cwd: jsPkg})

    // Deploy packs canonical archive (NO node_modules); PackageEnvironment materializes deps into stateDir/envs!
    const deployed = await host.deploy('acme/js-deps', jsPkg, t.signal)
    const jsOut = await (await host.startPackageSession('acme/js-deps', {n: 14}, {signal: t.signal})).wait()
    assert.deepEqual(jsOut, {status: 'completed', value: {tripled: 42}})
    // Unpacked immutable package archive remains 100% intact and verified.
    assert.ok(await host.store.verify(deployed.digest))

    // 2. Python package with local .venv site-packages works under python -I while isolating ambient PYTHONPATH.
    const pyPkg = join(dir, 'py-with-venv')
    await mkdir(pyPkg)
    await writeFile(join(pyPkg, 'berry.json'), JSON.stringify({name: 'acme/py-venv', main: 'app.py#calc'}))
    await writeFile(join(pyPkg, 'app.py'), `
import acme_py_dep

def calc(input, ctx):
    return {"quad": acme_py_dep.quad(input["n"])}
`)
    await execFileAsync('python3', ['-m', 'venv', '--without-pip', join(pyPkg, '.venv')])
    const venvPy = join(pyPkg, '.venv', process.platform === 'win32' ? 'Scripts' : 'bin', process.platform === 'win32' ? 'python.exe' : 'python')
    const {stdout: siteDir} = await execFileAsync(venvPy, ['-c', 'import site; print(site.getsitepackages()[0])'])
    await writeFile(join(siteDir.trim(), 'acme_py_dep.py'), 'def quad(n): return n * 4\n')

    const pyOut = await (await host.startPackageSession({kind: 'dir', path: pyPkg}, {n: 11}, {signal: t.signal})).wait()
    assert.deepEqual(pyOut, {status: 'completed', value: {quad: 44}})
  })
})
