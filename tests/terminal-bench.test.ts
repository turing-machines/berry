import {modelCalls} from './fixtures/model-calls.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { runTask, type Configuration } from '../bench/terminal-bench/src/task.ts'
import { compose } from '../composition/compose.ts'

function fixture(t: { after(callback: () => void): void }): Configuration {
  const root = mkdtempSync(join(tmpdir(), 'berry-tb-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const workspace = join(root, 'project')
  mkdirSync(workspace)
  return { workspace, logs: join(root, 'logs'), instruction: 'Write the answer to answer.txt and verify it.',
    model: 'deepseek/deepseek-v4-flash', connection: 'openrouter-deepseek-flash', deadline: Date.now() + 15000, calls: 12, steps: 24 }
}

test('benchmark host runs the production routine, changes the actual task workspace and retains dispatched model evidence', async t => {
  const config = fixture(t)
  let count = 0
  const send: typeof fetch = async (input, init) => {
    const body = await new Request(input, init).json() as { model: string; messages: unknown[]; max_tokens: number }
    assert.equal(body.model, config.model)
    assert.equal(body.max_tokens, 8192, 'Workspace routine uses selected catalog output allowance')
    if(modelCalls(body.messages).pending.size) return Response.json({choices:[{finish_reason:'stop',message:{role:'assistant',content:'Waiting for execution.'}}]})
    const first = count++ === 0
    if (!first) assert.match(JSON.stringify(body.messages), /observed 42/)
    return new Response(JSON.stringify({ id: `generation-${count}`, model: config.model, provider: 'fixture',
      choices: [{ finish_reason: first ? 'tool_calls' : 'stop', message: { role: 'assistant', content: first ? '' : 'Done.',
        ...(first ? { tool_calls: [{ id: 'write-answer', type: 'function', function: { name: 'exec', arguments: JSON.stringify({
          command: process.execPath, args: ['-e', "require('node:fs').writeFileSync('answer.txt', '42'); console.log('observed ' + require('node:fs').readFileSync('answer.txt', 'utf8'))"],
        }) } }] } : {}),
      } }], usage: { prompt_tokens: 100, completion_tokens: 20, cost: 0.001 } }), { headers: { 'content-type': 'application/json' } })
  }
  assert.equal(existsSync(join(config.workspace, 'answer.txt')), false)
  const summary = await runTask(config, { openrouter: 'fixture-not-a-key' }, {}, send)
  assert.equal(summary.outcome.status, 'completed')
  assert.equal(readFileSync(join(config.workspace, 'answer.txt'), 'utf8'), '42')
  assert.ok(summary.dispatched_models.length >= 2 && summary.dispatched_models.every(model=>model===config.model))
  assert.equal(summary.generations.length, summary.dispatched_models.length)
  assert.equal(summary.unresolved_calls.length, 0)
  const reopened = await compose(join(config.logs, 'machine.sqlite'), [], 1)
  try {
    const execution = reopened.inspect(summary.executionId)
    assert.equal(execution.outcome?.status, 'completed')
    const command = execution.calls.find(call => call.target?.id === 'exec')!
    assert.equal(command.outcome?.status, 'completed')
    assert.equal((command.outcome?.content as { exitCode: number }).exitCode, 0)
    assert.match(JSON.stringify(await reopened.value(command.args!)), /answer.txt/)
  } finally { await reopened.close() }
  await assert.rejects(runTask(config, { openrouter: 'fixture-not-a-key' }, {}, send), /EEXIST/)
})

test('benchmark host refuses mislabeled model runs before dispatch', async t => {
  const config = fixture(t)
  await assert.rejects(runTask({ ...config, model: 'other/model' }, { openrouter: 'fixture-not-a-key' }, {},
    async () => { throw new Error('Must not dispatch') }), /Harbor model must match/)
})

test('production compaction uses catalog output allowance and resumes with a recorded summary', async t => {
  const config = fixture(t)
  const allowances: number[] = []
  const send: typeof fetch = async (input, init) => {
    const body = await new Request(input, init).json() as { messages: unknown[]; max_tokens: number }
    allowances.push(body.max_tokens)
    const count = allowances.length, tools = count <= 3, summary = count === 4
    if (count === 5) assert.match(JSON.stringify(body.messages), /Retained findings/)
    return Response.json({ id: `generation-${count}`, model: config.model, provider: 'fixture',
      choices: [{ finish_reason: tools ? 'tool_calls' : summary && body.max_tokens < 8192 ? 'length' : 'stop',
        message: { role: 'assistant', content: tools ? '' : summary ? 'Retained findings' : 'Done.',
          ...(tools ? { tool_calls: [{ id: `list-${count}`, type: 'function', function: {
            name: 'list_directory', arguments: '{}',
          } }] } : {}),
        } }], usage: { prompt_tokens: tools ? 120000 : 100, completion_tokens: 20 } })
  }
  const result = await runTask(config, { openrouter: 'fixture-not-a-key' }, {}, send)
  assert.equal(result.outcome.status, 'completed')
  assert.deepEqual(allowances, [8192, 8192, 8192, 8192, 8192])
  const reopened = await compose(join(config.logs, 'machine.sqlite'), [], 1)
  try {
    assert.equal(reopened.executions.find(execution => execution.target.definition.name === 'compaction')?.outcome?.status, 'completed')
  } finally { await reopened.close() }
})

test('benchmark timeout cancels inference and preserves the terminal outcome', async t => {
  // Leave time for SQLite/compiler startup under the concurrent full suite;
  // this case verifies cancellation of an admitted inference, not boot speed.
  const config = { ...fixture(t), deadline: Date.now() + 3000 }
  let aborted = false
  const send: typeof fetch = async (_input, init) => new Promise((_resolve, reject) => {
    const signal = init!.signal!
    const abort = () => { aborted = true; reject(signal.reason) }
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
  })
  const result = await runTask(config, { openrouter: 'fixture-not-a-key' }, {}, send)
  assert.equal(result.outcome.status, 'deadline')
  assert.equal(aborted, true)
  assert.equal(JSON.parse(readFileSync(join(config.logs, 'summary.json'), 'utf8')).outcome.status, 'deadline')
})

test('benchmark state cannot be placed in the task workspace', async t => {
  const config = fixture(t)
  await assert.rejects(runTask({ ...config, logs: join(config.workspace, 'logs') }, {}, {}), /outside the workspace/)
  assert.equal(existsSync(join(config.workspace, 'logs/machine.sqlite')), false)
})

test('benchmark observation preserves cancellation through garbage collection and leaves no SDK timer', t => {
  const config = fixture(t)
  const script = `import {runTask} from ${JSON.stringify(new URL('../bench/terminal-bench/src/task.ts', import.meta.url).href)};
    let aborted = false;
    const timer = setInterval(() => globalThis.gc(), 50);
    try {
      const result = await runTask({...${JSON.stringify(config)}, deadline: Date.now() + 10000}, {openrouter:'fixture-key'}, {}, async (input, init) =>
        new Promise((_resolve, reject) => {
          const signal = init?.signal ?? input.signal;
          const abort = () => {aborted = true; reject(signal.reason)};
          if (signal.aborted) abort(); else signal.addEventListener('abort', abort, {once:true});
        }));
      console.log(JSON.stringify({status:result.outcome.status, aborted}));
    } finally {clearInterval(timer)};`
  const path = join(config.workspace, '..', 'cancellation.mjs')
  writeFileSync(path, script)
  const result = spawnSync(process.execPath, ['--expose-gc', path],
    {encoding: 'utf8', timeout: 20000})
  assert.equal(result.error, undefined, 'Completed cancellation must leave no SDK deadline keeping the process alive')
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), {status: 'deadline', aborted: true})
})

test('the finite benchmark process exits after owned cleanup even when a transport retains a handle', t => {
  for (const deadline of [false, true]) {
    const config = { ...fixture(t), deadline: Date.now() + (deadline ? 10000 : 30000) }
    const path = join(config.workspace, '..', 'task.json')
    writeFileSync(path, JSON.stringify(config))
    const preload = `setInterval(() => {}, 60000);
      globalThis.fetch = async (_request, init) => ${deadline
        ? 'new Promise((_, reject) => { const signal = init.signal; if (signal.aborted) reject(signal.reason); else signal.addEventListener("abort", () => reject(signal.reason), {once:true}); })'
        : 'Response.json({choices:[{finish_reason:"stop",message:{role:"assistant",content:"Done"}}]})'};`
    const result = spawnSync(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(preload)}`,
      'bench/terminal-bench/src/task.ts', path], { encoding: 'utf8', timeout: 20000,
      env: { PATH: process.env.PATH, OPENROUTER_API_KEY: 'fixture-not-a-key' } })
    assert.equal(result.error, undefined, 'An accepted terminal outcome must not wait for an unrelated handle')
    assert.equal(result.status, deadline ? 1 : 0, result.stderr)
    assert.ok(existsSync(join(config.logs, 'summary.json')), 'The process must reach an admitted outcome: ' + result.stderr)
    const summary = JSON.parse(readFileSync(join(config.logs, 'summary.json'), 'utf8'))
    assert.equal(summary.outcome.status, deadline ? 'deadline' : 'completed')
    assert.equal(JSON.parse(result.stdout).outcome.status, summary.outcome.status)
  }
})
