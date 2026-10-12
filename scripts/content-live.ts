import {modelDefaults} from '../composition/model-defaults.ts'
import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import { developmentAccess } from '../composition/development.ts'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { stringify } from 'yaml'
import { JavaScript } from '../adapters/code/javascript.ts'
import { Workspace } from '../adapters/workspace/workspace.ts'
import { compose } from '../composition/compose.ts'
import { workspaceBuildInput } from '../composition/build.ts'
import { models } from '../composition/models.ts'
import { buildComposition } from '../native/build.ts'
import { compositionLoader } from '../composition/native.ts'
import { Development } from '../composition/development.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import type { Json } from '../machine/memory/value.ts'

// Paid and bounded: address load -> imported interfaces -> parallel code calls.
if (!process.env.OPENROUTER_API_KEY) throw new Error('OPENROUTER_API_KEY is required')
const javascript = new JavaScript()
try {
  const requests: any[] = []
  const send: typeof fetch = async (url, init) => {
    if (requests.length >= 5) throw new Error('Live content witness exceeded five provider attempts')
    requests.push(JSON.parse(init!.body as string))
    return fetch(url, init)
  }
  const grants = [process.env.BERRY_GENERATION_CONNECTION ?? modelDefaults.generation.request]
  const catalog = models([new OpenRouterComponent(), new AnthropicComponent()], { openrouter: process.env.OPENROUTER_API_KEY }, send, grants)
  const directory = mkdtempSync(join(tmpdir(), 'berry-content-live-'))
  const path = join(directory, 'machine.sqlite'), options = { load: compositionLoader(catalog, grants, javascript) }
  const machine = await compose(path, catalog.bindings, 2, options)
  let snapshot: Uint8Array, receipt: Json
  try {
    const library = buildComposition([
      { path: 'guide.md', content: readFileSync('bundles/loading/guide.md', 'utf8') },
      { path: 'calculate.md', content: readFileSync('bundles/resources/main.md', 'utf8') },
    ], null, ['guide'], [], [], [{ uri: 'file:///table.json', mimeType: 'application/json',
      blob: readFileSync('bundles/resources/table.json').toString('base64') }])
    const installedLibrary = await machine.prepare(library, grants)
    const workspace = new Workspace(directory)
    const tools = new Development(developmentAccess(machine), grants, { calls: 12, steps: 24, concurrency: 2, timeout: 60000 },
      new SystemClock(), undefined, workspaceBuildInput(workspace)).bindings
    const build = tools.find(tool => tool.id === "machine.package.build")!
    assert.ok('tool' in build)
    writeFileSync(join(directory, 'main.md'), readFileSync('bundles/loading/main.md', 'utf8').replace('max_output_tokens: 512', 'max_output_tokens: 4096'))
    writeFileSync(join(directory, 'package.yaml'), stringify({exports: ['report_assistant'],
      imports: [{name: 'guide', root: installedLibrary, export: 'guide'}]}))
    const built = await build.tool.execute({manifest: 'package.yaml'},
    { id: 'build-live-content', signal: new AbortController().signal })
    assert.equal(built.isError, false, JSON.stringify(built.content))
    const consumer = await machine.export((built.content as { root: string }).root)
    const installed = await machine.prepare(consumer, grants)
    assert.equal(requests.length, 0)
    const id = await machine.invoke(installed, 'report_assistant',
      'After loading the instructions, calculate the report twice in one tool-call batch. Return one object if both results agree.',
      { calls: 12, steps: 24, concurrency: 2, deadline: Date.now() + 60000 })
    const outcome = await machine.run(id)
    writeFileSync(join(directory, 'requests.json'), JSON.stringify(requests, null, 2))
    assert.deepEqual(outcome, { status: 'completed', content: { items: 2, total: 15 } })
    const calls = machine.inspect(id).calls
    const loads = calls.filter(call => call.target?.definition.name === 'load')
    const reports = calls.filter(call => call.target?.definition.name === 'resource_report')
    assert.equal(loads.length, 1)
    assert.equal(reports.length, 2)
    assert.equal(reports[0]!.id.slice(0, reports[0]!.id.lastIndexOf('/')), reports[1]!.id.slice(0, reports[1]!.id.lastIndexOf('/')))
    assert.deepEqual(requests[0].tools.map((tool: any) => tool.function.name), ['load'])
    assert.ok(requests[1].tools.some((tool: any) => /^tool_[0-9a-f]{32}$/.test(tool.function.name)))
    assert.equal(machine.executions.filter(execution => execution.parentCallId).length, 2, 'reading the guide never invokes its model')
    snapshot = await machine.export()
    receipt = { directory, installedLibrary, installed, executionId: id, requests: requests.length,
      load: loads[0]!.outcome, reports: reports.map(call => call.outcome), result: outcome }
    writeFileSync(join(directory, 'consumer.bundle'), consumer)
    writeFileSync(join(directory, 'history.bundle'), snapshot)
    writeFileSync(join(directory, 'receipt.json'), JSON.stringify(receipt, null, 2))
  } finally { await machine.close() }
  const attempts = requests.length
  const reopened = await compose(path, catalog.bindings, 2, options)
  try { assert.deepEqual(await reopened.export(), snapshot!) } finally { await reopened.close() }
  const restored = await compose(join(directory, 'restored.sqlite'), catalog.bindings, 2, { ...options, bundle: snapshot! })
  try { assert.deepEqual(await restored.export(), snapshot!) } finally { await restored.close() }
  assert.equal(requests.length, attempts)
  console.log(JSON.stringify({ directory, requests: attempts, result: (receipt! as any).result, reopening: 'identical', restoration: 'identical' }, null, 2))
} finally { await javascript.close() }
