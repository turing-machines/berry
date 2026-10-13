import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { stringify } from 'yaml'
import { buildAssembly, openAssembly, checkAssembly } from '../composition/assembly.ts'
import { HostComponents } from '../composition/components.ts'
import { modelDefaults } from '../composition/model-defaults.ts'
import type { Json } from '../machine/memory/value.ts'
import type { Outcome } from '../machine/control/call.ts'

// Paid, finite whole-assembly acceptance. ffmpeg is a fixture-generation tool,
// not a machine dependency. Never retry a failed model task until it passes.
if (!process.env.OPENROUTER_API_KEY) throw new Error('OPENROUTER_API_KEY is required')
const directory = mkdtempSync(join(tmpdir(), 'berry-assembly-live-'))
console.log(`Assembly acceptance artifacts: ${directory}`)
const selected = process.argv.slice(2)
const cases = ['workspace', 'image', 'audio', 'video', 'pdf']
if (selected.some(name => !cases.includes(name))) throw new Error('Unknown acceptance case')
const reports: Record<string, unknown>[] = []
const write = (path: string, value: unknown) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n')
const ffmpeg = (args: string[]) => {
  const result = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-threads', '1', '-filter_threads', '1', ...args],
    { encoding: 'utf8', timeout: 10000, maxBuffer: 1_048_576 })
  assert.equal(result.status, 0, `Fixture generation failed: ${result.stderr || result.error?.message}`)
}
function pdf(text: string): Buffer {
  const stream = `BT /F1 20 Tf 60 720 Td (${text}) Tj ET`
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`]
  let output = '%PDF-1.4\n'
  const offsets = [0]
  for (const [i, object] of objects.entries()) {
    offsets.push(output.length)
    output += `${i + 1} 0 obj\n${object}\nendobj\n`
  }
  const xref = output.length
  output += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('')}`
  output += `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(output)
}

for (const name of cases.filter(name => !selected.length || selected.includes(name))) {
  const path = join(directory, name), workspace = join(path, 'project'), state = join(path, 'machine.sqlite')
  mkdirSync(workspace, { recursive: true })
  let report: Record<string, unknown> = { name, status: 'failed' }
  let installed: HostComponents | undefined
  let machine: Awaited<ReturnType<typeof openAssembly>>['machine'] | undefined
  let running: Promise<Outcome> | undefined
  let observe: Promise<void> | undefined
  const requests: { status: number }[] = []
  const output: Json[] = []
  let attempts = 0, beforeCompletion = false
  try {
    const testSource = "import assert from 'node:assert/strict'\nimport { sum } from './sum.mjs'\nassert.equal(sum(2, 3), 5)\nassert.equal(sum(-1, 1), 0)\n"
    let input: Json
    let prompt: string
    let expected: Json | undefined
    let modality: string | undefined
    if (name === 'workspace') {
      writeFileSync(join(workspace, 'sum.mjs'), 'export function sum(a, b) { return a - b }\n')
      writeFileSync(join(workspace, 'check.mjs'), testSource)
      const before = spawnSync(process.execPath, ['check.mjs'], { cwd: workspace, timeout: 5000 })
      assert.notEqual(before.status, 0)
      input = "Run node check.mjs to observe the failure. Read sum.mjs, fix it with computer.edit_text, and run node check.mjs again. Do not change check.mjs. Explain briefly what you are doing before your tool calls, then report the observed result."
      prompt = readFileSync('bundles/workspace/main.md', 'utf8').replace('operation: generation', 'operation: generation\n    interaction: stream')
    } else {
      const file = join(path, `input.${name === 'image' ? 'png' : name === 'audio' ? 'wav' : name === 'video' ? 'mp4' : 'pdf'}`)
      let question: string, mediaType: string
      if (name === 'image') {
        ffmpeg(['-f', 'lavfi', '-i', 'color=white:s=320x240', '-vf',
          'drawbox=x=30:y=130:w=60:h=80:color=red:t=fill,drawbox=x=130:y=30:w=60:h=180:color=blue:t=fill,drawbox=x=230:y=90:w=60:h=120:color=green:t=fill',
          '-frames:v', '1', '-threads', '1', file])
        question = 'Which color is the tallest bar in this chart? Reply with one lowercase color word.'
        mediaType = 'image/png'
        modality = 'image'
        expected = 'blue'
      } else if (name === 'audio') {
        ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=660:duration=4:sample_rate=16000', '-af',
          "volume=enable='not(between(t,0.5,1)+between(t,2,2.5))':volume=0", '-c:a', 'pcm_s16le', file])
        question = 'Count the distinct audible beeps in this recording, ignoring the silence. Reply with only the number.'
        mediaType = 'audio/wav'
        modality = 'audio'
        expected = '2'
      } else if (name === 'video') {
        ffmpeg(['-f', 'lavfi', '-i', 'color=red:s=160x120:r=10:d=4', '-vf',
          "drawbox=x=0:y=0:w=iw:h=ih:color=blue:t=fill:enable='gte(t,2)'", '-c:v', 'libx264', '-threads', '1', '-pix_fmt', 'yuv420p', file])
        question = 'Describe the order of the two screen colors in this video. Reply only with the two lowercase color words separated by a comma.'
        mediaType = 'video/mp4'
        modality = 'video'
        expected = 'red,blue'
      } else {
        writeFileSync(file, pdf('Invoice B-204. Total USD 37.50.'))
        question = 'Read the invoice and reply only with its total as a decimal number with two fractional digits.'
        mediaType = 'application/pdf'
        modality = 'file'
        expected = '37.50'
      }
      input = { parts: [{ text: question }, { mediaType, raw: readFileSync(file).toString('base64') }] }
      prompt = `---\n${stringify({ name: 'media-task', description: 'Interpret supplied media.', input: { type: 'object' },
        model: { select: { operation: 'generation', input_modalities: [modality] }, max_output_tokens: 512 },
        port: { input: true, output: true, limits: { messages: 64, bytes: 4_194_304, pending: 8 } } })}---\nAnswer the user's question from the supplied content. Do not invent missing information.\n`
    }
    const connection = name === 'workspace' ? modelDefaults.generation.stream : name === 'image' || name === 'pdf' ? modelDefaults.generation.request : 'openrouter-gemini'
    writeFileSync(join(path, 'main.md'), prompt)
    const tools = name === 'workspace' ? ["computer.create_directory", "computer.list_directory", "computer.read_text", "computer.read_media", "computer.write_text", "computer.edit_text", "computer.exec", "computer.write_stdin"] : []
    const entry = name === 'workspace' ? 'workspace-task' : 'media-task'
    writeFileSync(join(path, 'package.yaml'), stringify({kind: 'agent', name: `test/assembly-${name}`, version: '1', title: name === 'workspace' ? 'Workspace task' : 'Media task', description: `Exercise the ${name} assembly.`, entry, ...(name === 'workspace' ? {imports: [{name: 'compaction', manifest: resolve('bundles/compaction/package.yaml'), export: 'compaction'}]} : {})}))
    writeFileSync(join(path, 'assembly.yaml'), stringify({ models: { preference: [connection] },
      capabilities: tools, packages: {'berry/openrouter': {version: '2'}, ...(name === 'workspace' ? {'berry/local-computer': {version: '2'}} : {}),
        [`test/assembly-${name}`]: {version: '1', source: './package.yaml'}},
      entry: `test/assembly-${name}`,
      permissions: [connection, ...tools],
      limits: { calls: 24, steps: 48, concurrency: 2, timeout: 120000 } }))
    installed = await new HostComponents({ workspace, state, environment: { PATH: process.env.PATH ?? '/usr/bin:/bin', LANG: 'C.UTF-8' } }).open()
    const bytes = await buildAssembly(join(path, 'assembly.yaml'))
    const open = () => openAssembly(state, bytes, installed!, { openrouter: process.env.OPENROUTER_API_KEY! }, async (url, init) => {
      if (++attempts > (name === 'workspace' ? 12 : 1)) throw new Error('Provider request allowance exceeded')
      const response = await fetch(url, init)
      requests.push({ status: response.status })
      return response
    })
    const opened = await open()
    const assembly = opened.assembly
    machine = opened.machine
    const id = await machine.start(assembly.entry!.target, input, assembly.entry!.permissions,
      { calls: 24, steps: 48, concurrency: 2, deadline: Date.now() + 120000 })
    const observer = new AbortController()
    const stream = machine.subscribe(id, { signal: observer.signal, limit: 8 })
    observe = (async () => {
      for await (const page of stream) {
        for (const record of page.records) if (record.direction === 'output') {
          output.push(record.content)
          if (!page.outcome) beforeCompletion = true
        }
      }
    })()
    // Attach rejection handlers immediately: a storage failure can stop both paths.
    void observe.catch(() => {})
    running = machine.run(id)
    const outcome = await running
    await observe
    report = { ...report, executionId: id, outcome, requests, attempts, fragments: output.length, beforeCompletion }
    write(join(path, 'output.json'), output)
    assert.equal(outcome.status, 'completed')
    if (name === 'workspace') {
      assert.ok(beforeCompletion && output.length > 1, 'Expected live output before completion')
      assert.equal(readFileSync(join(workspace, 'check.mjs'), 'utf8'), testSource)
      const verified = spawnSync(process.execPath, ['check.mjs'], { cwd: workspace, encoding: 'utf8', timeout: 5000 })
      writeFileSync(join(path, 'independent-check.txt'), verified.stdout + verified.stderr)
      assert.equal(verified.status, 0)
      const commands = (await machine.details(id)).calls.filter(call => call.target?.id === "computer.exec")
      assert.ok(commands.length >= 2)
      assert.notEqual((commands[0]!.outcome!.content as { exitCode: number }).exitCode, 0)
      assert.equal((commands.at(-1)!.outcome!.content as { exitCode: number }).exitCode, 0)
      const edits = machine.inspect(id).calls.filter(call => call.target?.id === "computer.edit_text" && call.outcome?.status === 'completed')
      assert.ok(edits.length)
    } else assert.equal(String(outcome.content).trim().toLowerCase().replace(/,\s+/g, ','), expected)
    const page = (await machine.read(id))
    await machine.close()
    machine = undefined
    const db = new DatabaseSync(state, { readOnly: true })
    let records: { commit: { events: Record<string, any>[] } }[]
    try { records = db.prepare('SELECT record FROM commits ORDER BY sequence').all().map(row => JSON.parse(String(row.record))) }
    finally { db.close() }
    assert.equal(records.flatMap(r => r.commit.events).filter(e => e.type === 'execution.completed' && e.executionId === id).length, 1)
    if (name === 'workspace') {
      const streaming = records.filter(r => r.commit.events.some(e => e.type === 'port.message' && e.portId === id))
      assert.ok(streaming.length)
      for (const record of streaming) assert.ok(record.commit.events.some(e => e.type === 'port.message' && e.portId !== id), 'Forwarded output must share its source commit')
    }
    machine = (await open()).machine
    checkAssembly(machine, assembly)
    const before = attempts
    assert.deepEqual((await machine.read(id)), page)
    assert.deepEqual(await machine.run(id), outcome)
    assert.equal(attempts, before, 'Reopening completed work must not infer again')
    report = { ...report, status: 'passed', commits: records.length, completedReopen: 'same result and cursor, no inference' }
  } catch (error) {
    report = { ...report, status: 'failed', requests, attempts, detail: error instanceof Error ? error.message : 'Acceptance failed' }
    process.exitCode = 1
  } finally {
    await machine?.close()
    await running?.catch(() => {})
    await observe?.catch(() => {})
    await installed?.close()
    reports.push(report)
    write(join(path, 'report.json'), report)
    write(join(directory, 'report.json'), reports)
    console.log(JSON.stringify(report))
  }
}
