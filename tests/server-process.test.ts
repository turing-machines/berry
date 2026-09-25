import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { once } from 'node:events'
import { DatabaseSync } from 'node:sqlite'
import { token } from './fixtures/server-bindings.ts'
import { components } from '../composition/components.ts'
import { loadAssembly } from '../composition/assembly.ts'
import { compose } from '../composition/compose.ts'

async function launch(t: TestContext, args: string[], environment: NodeJS.ProcessEnv = {}) {
  const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...environment } })
  let out = '', err = ''
  const exited = once(child, 'exit')
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited
  })
  child.stderr.on('data', data => { err += data })
  const ready = new Promise<{ url: string; machineId: string }>((resolve, reject) => {
    child.stdout.on('data', data => {
      out += data
      if (out.includes('\n')) {
        try { resolve(JSON.parse(out.split('\n')[0]!)) } catch (error) { reject(error) }
      }
    })
    child.once('error', reject)
    child.once('exit', () => reject(new Error(err || 'Server exited before listening')))
  })
  const timeout = AbortSignal.timeout(10_000)
  const address = await Promise.race([ready, new Promise<never>((_, reject) => {
    timeout.addEventListener('abort', () => reject(new Error('Server startup timed out')), { once: true })
  })])
  const request = async (path: string, body?: unknown) => {
    const response = await fetch(address.url + path, { method: body === undefined ? 'GET' : 'POST',
      signal: AbortSignal.timeout(5000), headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    assert.ok(response.ok, `HTTP ${response.status}: ${await (!response.ok ? response.text() : Promise.resolve(''))}`)
    return response.json() as Promise<any>
  }
  const observe = async (id: string, until: (page: any) => boolean) => {
    const response = await fetch(`${address.url}/ports/${encodeURIComponent(id)}/events`, {
      headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5000),
    })
    let buffer = ''
    for await (const chunk of response.body!) {
      buffer += new TextDecoder().decode(chunk)
      let index: number
      while ((index = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, index)
        buffer = buffer.slice(index + 2)
        const page = JSON.parse(block.split('\n').find(line => line.startsWith('data: '))!.slice(6))
        if (until(page)) return page
      }
    }
    throw new Error('Server closed before expected observation')
  }
  return { ...address, child, exited, request, observe }
}

function workspace(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'berry-server-process-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const state = join(directory, 'machine.sqlite'), effects = join(directory, 'effects.txt')
  const recorded = () => {
    const db = new DatabaseSync(state, { readOnly: true })
    try {
      return db.prepare('SELECT record FROM commits ORDER BY sequence').all()
        .flatMap(row => JSON.parse(row.record as string).commit.events) as Record<string, any>[]
    } finally { db.close() }
  }
  return { directory, state, effects, recorded }
}

test('HTTP receipts and native questions survive SIGKILL; reopening accepts one answer without repeating the question', async t => {
  const w = workspace(t)
  const args = ['tests/fixtures/server-process.ts', w.state, 'native', w.effects]
  const first = await launch(t, args)
  const receipt = await first.request('/executions', { requestId: 'durable-start', input: {} })
  await first.observe(receipt.executionId, page => page.cursor === 2)
  first.child.kill('SIGKILL')
  await first.exited
  const second = await launch(t, args)
  assert.equal(second.machineId, first.machineId)
  assert.deepEqual(await second.request('/executions', { requestId: 'durable-start', input: {} }), receipt)
  const encoded = encodeURIComponent(receipt.executionId)
  const answer = { messages: [{ id: 'answer', content: { format: 'JSON' } }] }
  assert.deepEqual(await second.request(`/ports/${encoded}/messages`, answer), { sequences: [3] })
  const completed = await second.observe(receipt.executionId, page => page.outcome !== null)
  assert.deepEqual(completed.outcome, { status: 'completed', content: [{ format: 'JSON' }] })
  assert.equal(completed.cursor, 4)
  second.child.kill('SIGTERM')
  assert.equal((await second.exited)[0], 0)
  const events = w.recorded()
  assert.equal(events.filter(event => event.type === 'execution.started').length, 1)
  assert.equal(events.filter(event => event.type === 'port.message').length, 4)
  assert.equal(events.filter(event => event.type === 'execution.stepped' && event.consumeMessages?.includes('answer')).length, 1)
})

test('HTTP process death after an external effect restores unknown and never repeats that effect', async t => {
  const w = workspace(t)
  const args = ['tests/fixtures/server-process.ts', w.state, 'external', w.effects]
  const first = await launch(t, args)
  const receipt = await first.request('/executions', { requestId: 'external-start' })
  await first.observe(receipt.executionId, page => page.cursor === 1)
  first.child.kill('SIGKILL')
  await first.exited
  const second = await launch(t, args)
  const result = await second.observe(receipt.executionId, page => page.outcome !== null)
  assert.equal(result.outcome.status, 'unknown')
  assert.deepEqual(await second.request('/executions', { requestId: 'external-start' }), receipt)
  second.child.kill('SIGTERM')
  await second.exited
  assert.equal(readFileSync(w.effects, 'utf8').trim().split('\n').length, 1)
  const events = w.recorded()
  assert.equal(events.filter(event => event.type === 'call.dispatched').length, 1)
  assert.equal(events.filter(event => event.type === 'call.completed').length, 1)
})

test('the composition entrypoint serves the declared code assembly without needing model credentials', async t => {
  const w = workspace(t)
  const assembly = join(w.directory, 'assembly.yaml')
  writeFileSync(assembly, 'components: [text-report, word-count]\nentry: text-report\npermissions: [word-count]\nlimits:\n  calls: 4\n  steps: 8\n  concurrency: 2\n  timeout: 10000\n')
  const host = await launch(t, [resolve('composition/serve.ts'), w.state, assembly], {
    BERRY_SERVER_TOKEN: token, BERRY_SERVER_PORT: '0', OPENROUTER_API_KEY: '', ANTHROPIC_API_KEY: '',
  })
  const started = await host.request('/executions', { requestId: 'code', input: 'one two three' })
  const until = Date.now() + 5000
  let view: any
  do {
    view = await host.request('/executions/' + encodeURIComponent(started.executionId))
    if (view.outcome) break
    await new Promise(resolve => setTimeout(resolve, 20))
  } while (Date.now() < until)
  assert.equal(view.outcome?.status, 'completed')
  assert.equal(JSON.stringify(view.outcome.content).includes('3'), true)
  host.child.kill('SIGTERM')
  assert.equal((await host.exited)[0], 0)
})

test('server startup refuses changed active grants before listening or advancing the journal', async t => {
  const w = workspace(t)
  const installed = components()
  const assembly = loadAssembly('assemblies/text.yaml', installed.bindings, {}, fetch)
  const machine = compose(w.state, assembly.bindings, 2)
  machine.start(assembly.entry.target, 'pending', assembly.entry.permissions,
    { calls: 8, steps: 16, concurrency: 2, deadline: Date.now() + 10000 })
  machine.close()
  await installed.close()
  const before = w.recorded()
  const changed = join(w.directory, 'changed.yaml')
  writeFileSync(changed, 'components: [text-report, word-count]\nentry: text-report\npermissions: []\nlimits: {calls: 8, steps: 16, concurrency: 2, timeout: 10000}\n')
  await assert.rejects(launch(t, ['composition/serve.ts', w.state, changed], {
    BERRY_SERVER_TOKEN: token, BERRY_SERVER_PORT: '0',
  }), /permission is no longer granted/)
  assert.deepEqual(w.recorded(), before)
})
