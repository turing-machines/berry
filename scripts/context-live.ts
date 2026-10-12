import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {modelDefaults} from '../composition/model-defaults.ts'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { setTimeout } from 'node:timers/promises'
import { DatabaseSync } from 'node:sqlite'
import { stringify } from 'yaml'
import { HostComponents } from '../composition/components.ts'
import { buildAssembly, openAssembly, checkAssembly } from '../composition/assembly.ts'

const generationModel = new OpenRouterComponent().describe().models.find(model => model.connection === modelDefaults.generation.request)!.id

// Paid acceptance across actual process exit. The low threshold exercises the
// same policy without filling a production-sized model window.
const [mode, directory, executionId] = process.argv.slice(2)
const timeout = 900_000
const model = generationModel
if (mode === 'worker') {
  if (!directory || !process.env.OPENROUTER_API_KEY) throw new Error('Missing worker inputs')
  const state = join(directory, 'machine.sqlite')
  const installed = await new HostComponents({ workspace: join(directory, 'project'), state,
    environment: { PATH: process.env.PATH ?? '/usr/bin:/bin', LANG: 'C.UTF-8' } }).open()
  let requests = 0
  const {machine, assembly} = await openAssembly(state, await buildAssembly(join(directory, 'assembly.yaml')), installed, { openrouter: process.env.OPENROUTER_API_KEY }, (url, init) => {
    if (++requests > 16) throw new Error('Provider request allowance exceeded')
    assert.equal(JSON.parse(String(init?.body)).model, model)
    return fetch(url, init)
  })
  try {
    checkAssembly(machine, assembly)
    const id = executionId ?? (await machine.start(assembly.entry!.target,
      "Read notes.txt and sum.mjs first. Run node --test sum.test.mjs to observe the failure. Fix sum.mjs using computer.edit_text without modifying tests or notes. Run the test again. Report the result and preserve the exact project marker from the notes in your final answer.",
      assembly.entry!.permissions, { calls: 48, steps: 72, concurrency: 2, deadline: Date.now() + timeout }))
    if (!executionId) {
      const running = machine.run(id)
      void running.catch(() => {})
      const end = Date.now() + timeout
      while (!machine.inspect(id).calls.some(call => call.target?.definition.name === 'compaction' && call.outcome?.status === 'completed')) {
        if (Date.now() > end || machine.inspect(id).outcome) throw new Error('No accepted summary before completion or timeout')
        await setTimeout(5)
      }
      const saved = (await machine.value(machine.inspect(id).state!)) as { phase: string }
      assert.equal(saved.phase, 'summary')
      console.log(JSON.stringify({ id, requests, phase: saved.phase }))
    } else console.log(JSON.stringify({ id, requestsBefore: requests, outcome: await machine.run(id), requests }))
  } finally {
    await machine.close()
    await installed.close()
  }
} else {
  if (!process.env.OPENROUTER_API_KEY) throw new Error('OPENROUTER_API_KEY is required')
  const directory = mkdtempSync(join(tmpdir(), 'berry-context-live-'))
  const project = join(directory, 'project'), state = join(directory, 'machine.sqlite')
  mkdirSync(project)
  const notes = 'Project marker: NEBULA-17. Preserve this marker when reporting completion.\n'
    + Array.from({ length: 60 }, (_, i) => `Reference ${i + 1}: preserve public function names, keep the task limited to arithmetic correctness, and validate observed behavior.\n`).join('')
  const testSource = `import { test } from 'node:test'\nimport assert from 'node:assert/strict'\nimport { sum } from './sum.mjs'\ntest('adds numbers', () => { assert.equal(sum(2, 3), 5); assert.equal(sum(-1, 1), 0) })\n`
  writeFileSync(join(project, 'notes.txt'), notes)
  writeFileSync(join(project, 'sum.mjs'), 'export function sum(a, b) { return a - b }\n')
  writeFileSync(join(project, 'sum.test.mjs'), testSource)
  writeFileSync(join(directory, 'main.md'), readFileSync('bundles/workspace/main.md', 'utf8')
    .replace('max_tokens: 120000', 'max_tokens: 1000'))
  writeFileSync(join(directory, 'package.yaml'), stringify({kind: 'agent', name: 'test/workspace-context', version: '1', title: 'Workspace task', description: 'Exercise workspace work and retained context.', entry: 'workspace-task', imports: [{name: 'compaction', manifest: resolve('bundles/compaction/package.yaml'), export: 'compaction'}]}))
  writeFileSync(join(directory, 'assembly.yaml'), stringify({ models: { preference: [modelDefaults.generation.request] },
    capabilities: ["computer.create_directory", "computer.list_directory", "computer.read_text", "computer.read_media", "computer.write_text", "computer.edit_text", "computer.exec", "computer.write_stdin"],
    packages: {"berry/local-computer": {version: "2"}, "berry/openrouter": {version: "2"}, "test/workspace-context": {version: "1", source: './package.yaml'}}, entry: "test/workspace-context",
    permissions: [modelDefaults.generation.request, "computer.create_directory", "computer.list_directory", "computer.read_text", "computer.read_media", "computer.write_text", "computer.edit_text", "computer.exec", "computer.write_stdin"],
    limits: { calls: 48, steps: 72, concurrency: 2, timeout } }))
  const run = (name: string, id?: string) => {
    const result = spawnSync(process.execPath, [resolve('scripts/context-live.ts'), 'worker', directory, ...(id ? [id] : [])],
      { encoding: 'utf8', timeout: timeout + 10_000, maxBuffer: 1_048_576 })
    writeFileSync(join(directory, `${name}.stdout`), result.stdout ?? '')
    writeFileSync(join(directory, `${name}.stderr`), result.stderr ?? '')
    assert.equal(result.status, 0, `${name} failed; inspect its retained stderr`)
    return JSON.parse(result.stdout)
  }
  const records = async () => {
    const db = new DatabaseSync(state, { readOnly: true })
    try { return db.prepare('SELECT record FROM commits ORDER BY sequence').all().map(row => String(row.record)) }
    finally { db.close() }
  }
  console.log(`Context acceptance artifacts: ${directory}`)
  let report
  try {
    const first = run('before-restart')
    const boundary = await records()
    const second = run('after-restart', first.id)
    assert.equal(second.outcome.status, 'completed')
    assert.match(String(second.outcome.content), /NEBULA-17/)
    assert.equal(readFileSync(join(project, 'notes.txt'), 'utf8'), notes)
    assert.equal(readFileSync(join(project, 'sum.test.mjs'), 'utf8'), testSource)
    const check = spawnSync(process.execPath, ['--test', 'sum.test.mjs'], { cwd: project, encoding: 'utf8', timeout: 5000 })
    writeFileSync(join(directory, 'independent-check.txt'), check.stdout + check.stderr)
    assert.equal(check.status, 0)
    const completed = await records()
    assert.deepEqual(completed.slice(0, boundary.length), boundary)
    const events = completed.flatMap(record => JSON.parse(record).commit.events)
    const dispatched = events.filter(event => event.type === 'call.dispatched').map(event => event.callId)
    const outcomes = events.filter(event => event.type === 'call.completed').map(event => event.callId)
    assert.equal(new Set(dispatched).size, dispatched.length)
    assert.equal(new Set(outcomes).size, outcomes.length)
    assert.ok(events.filter(event => event.type === 'execution.started' && event.target.definition.name === 'compaction').length > 0)
    const last = run('completed-resume', first.id)
    assert.equal(last.requests, 0)
    assert.deepEqual(await records(), completed)
    report = { status: 'passed', model, executionId: first.id, providerRequests: first.requests + second.requests,
      boundaryCommits: boundary.length, commits: completed.length, independentCheck: 'passed', marker: 'preserved',
      completedResume: 'unchanged history, no provider calls' }
  } catch (error) {
    report = { status: 'failed', detail: error instanceof Error ? error.message : 'Acceptance failed' }
    process.exitCode = 1
  }
  writeFileSync(join(directory, 'report.json'), JSON.stringify(report, null, 2) + '\n')
  console.log(JSON.stringify(report, null, 2))
}
