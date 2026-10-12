import {LocalComputerResource} from '../components/computer/resource.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { stringify } from 'yaml'
import { Processes } from '../components/computer/processes.ts'
import { processTools } from '../components/computer/tools.ts'
import { Workspace } from '../adapters/workspace/workspace.ts'
import { fileTools } from '../adapters/workspace/files.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import { JavaScript } from '../adapters/code/javascript.ts'
import { ModelCatalog } from '../machine/models/catalog.ts'
import { readContent } from '../machine/ports/content.ts'
import { compose } from '../composition/compose.ts'
import { buildComposition } from '../native/build.ts'
import { compositionLoader } from '../composition/native.ts'

test('an installed code agent creates a project, interacts with its command and reads the generated media through common calls', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-computer-journey-')), root = join(directory, 'workspace')
  await mkdir(root)
  const workspace = new Workspace(root), code = new JavaScript()
  const processes = new Processes(workspace, new SystemClock(), new LocalComputerResource('computer', { PATH: process.env.PATH ?? '', ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) }, new SystemClock()))
  const tools = [...fileTools('computer', workspace), ...processTools('computer', processes)]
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
    output: { type: 'object' }, tools: ["computer.create_directory", "computer.write_text", "computer.exec", "computer.write_stdin", "computer.read_media"] }
  const source = `---\n${stringify(definition)}---\nexport default async function(input, tools) { await tools["computer.create_directory"]({path:'project'});
    await tools["computer.write_text"]({path:'project/main.cjs',content:${JSON.stringify(command)}});
    let value = await tools["computer.exec"]({command:${JSON.stringify(process.execPath)},args:['main.cjs'],cwd:'project',yield_time_ms:0,timeout:5000});
    let output = value.stdout;
    value = await tools["computer.write_stdin"]({session_id:value.session_id,chars:'Exact 🌍 input',end:true,after:value.cursor});
    output += value.stdout;
    while(value.state !== 'exited' || value.more) {value = await tools["computer.write_stdin"]({session_id:value.session_id,after:value.cursor}); output += value.stdout;}
    if(value.exitCode !== 0 || value.truncated || value.timedOut || output !== 'Exact 🌍 input') throw new Error('Command evidence did not match');
    return tools["computer.read_media"]({path:'project/result.bin',mediaType:'application/octet-stream'}); }`
  const installed = await machine.prepare(buildComposition([{ path: 'main.md', content: source }], 'computer_work', [], permissions), permissions)
  const id = await machine.invoke(installed, 'computer_work', undefined,
    { calls: 24, steps: 48, concurrency: 2, deadline: Date.now() + 15000 })
  const outcome = await machine.run(id)
  assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
  const media = readContent(outcome.content)!.parts[1]!
  assert.ok('raw' in media)
  assert.deepEqual(Buffer.from(media.raw, 'base64'), Buffer.from([0, 255, 10]))
  assert.equal(await readFile(join(root, 'project/main.cjs'), 'utf8'), command)
  const calls = machine.inspect(id).calls
  assert.deepEqual(calls.slice(0, 4).map(call => call.target!.definition.name), ["computer.create_directory", "computer.write_text", "computer.exec", "computer.write_stdin"])
  assert.equal(calls.at(-1)!.target!.definition.name, "computer.read_media")
  assert.ok(calls.every(call => call.dispatched && call.outcome?.status === 'completed'))
})
