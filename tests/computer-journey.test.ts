import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { stringify } from 'yaml'
import { Processes } from '../adapters/computer/processes.ts'
import { processTools } from '../adapters/computer/tools.ts'
import { Workspace } from '../adapters/workspace/workspace.ts'
import { fileTools } from '../adapters/workspace/files.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import { JavaScript } from '../adapters/code/javascript.ts'
import { ModelCatalog } from '../machine/models/catalog.ts'
import { readContent } from '../machine/ports/content.ts'
import { compose } from '../composition/compose.ts'
import { buildComposition } from '../routines/build.ts'
import { compositionLoader } from '../routines/load.ts'

test('an installed code agent creates a project, interacts with its command and reads the generated media through common calls', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-computer-journey-')), root = join(directory, 'workspace')
  await mkdir(root)
  const workspace = new Workspace(root), code = new JavaScript()
  const processes = new Processes(workspace, { PATH: process.env.PATH ?? '', ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) }, new SystemClock())
  const tools = [...fileTools(workspace), ...processTools(processes)]
  const bindings = tools.map(tool => ({ id: tool.definition.name, version: processes.version, tool }))
  const permissions = bindings.map(binding => binding.id)
  const machine = await compose(join(directory, 'machine.sqlite'), bindings, 2,
    { load: compositionLoader(new ModelCatalog([]), permissions, code) })
  t.after(async () => {
    await machine.close(); await processes.close(); await code.close(); await workspace.close()
    await rm(directory, { recursive: true, force: true })
  })
  const command = `let value = ''; process.stdin.setEncoding('utf8'); process.stdin.on('data', text => { value += text });
    process.stdin.on('end', () => { require('node:fs').writeFileSync('result.bin', Buffer.from([0,255,10])); process.stdout.write(value) })`
  const definition = { name: 'computer_work', description: 'Create and verify a generated artifact with common tools.', language: 'javascript',
    output: { type: 'object' }, tools: ['create_directory', 'write_file', 'exec', 'write_stdin', 'read_media_file'] }
  const source = `---\n${stringify(definition)}---\nexport function step({state, results}) {
    const consume = results.map(result => result.id)
    const next = (phase, target, args, extra = {}) => ({state: {phase, ...extra}, consume, calls: [{target, args}]})
    if (state === null) return next('directory', 'create_directory', {path: 'project'})
    const outcome = results[0].outcome
    if (outcome.status !== 'completed') return {state, consume, calls: [], result: outcome}
    if (state.phase === 'directory') return next('file', 'write_file', {path: 'project/main.cjs', content: ${JSON.stringify(command)}})
    if (state.phase === 'file') return next('start', 'exec', {command: ${JSON.stringify(process.execPath)}, args: ['main.cjs'], cwd: 'project', yield_time_ms: 0, timeout: 5000})
    if (state.phase === 'start') return next('observe', 'write_stdin', {session_id: outcome.content.session_id, chars: 'Exact 🌍 input', end: true, after: outcome.content.cursor}, {output: outcome.content.stdout})
    if (state.phase === 'observe') {
      const result = outcome.content, output = state.output + result.stdout
      if (result.state !== 'exited' || result.more) return next('observe', 'write_stdin', {session_id: result.session_id, after: result.cursor}, {output})
      if (result.exitCode !== 0 || result.truncated || result.timedOut || output !== 'Exact 🌍 input') return {state, consume, calls: [], result: {status: 'failed', content: 'Command evidence did not match'}}
      return next('media', 'read_media_file', {path: 'project/result.bin', mediaType: 'application/octet-stream'})
    }
    return {state, consume, calls: [], result: outcome}
  }`
  const installed = await machine.install(buildComposition([{ path: 'main.md', content: source }], 'computer_work', [], permissions), permissions)
  const id = await machine.startInstalled(installed, 'computer_work', undefined,
    { calls: 24, steps: 48, concurrency: 2, deadline: Date.now() + 15000 })
  const outcome = await machine.run(id)
  assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
  const media = readContent(outcome.content)!.parts[1]!
  assert.ok('raw' in media)
  assert.deepEqual(Buffer.from(media.raw, 'base64'), Buffer.from([0, 255, 10]))
  assert.equal(await readFile(join(root, 'project/main.cjs'), 'utf8'), command)
  const calls = machine.inspect(id).calls
  assert.deepEqual(calls.slice(0, 4).map(call => call.target!.definition.name), ['create_directory', 'write_file', 'exec', 'write_stdin'])
  assert.equal(calls.at(-1)!.target!.definition.name, 'read_media_file')
  assert.ok(calls.every(call => call.dispatched && call.outcome?.status === 'completed'))
})
