import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { Host } from '../composition/host.ts'
import { Machine } from '../machine/machine.ts'
import { History } from '../machine/history/history.ts'
import { Control } from '../machine/control/control.ts'
import { Bindings } from '../machine/control/bindings.ts'
import { MemoryStore } from '../adapters/stores/memory.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import type { Binding } from '../machine/control/step.ts'

const directory = mkdtempSync(join(tmpdir(), 'berry-client-ui-'))
console.log(`Client UI artifacts: ${directory}`)
const file = (name: string) => join(directory, name)
function media(args: string[]) {
  const result = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-threads', '1', '-filter_threads', '1', ...args], { timeout: 15000, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr || result.error?.message)
}
media(['-f', 'lavfi', '-i', 'color=white:s=320x240', '-vf', 'drawbox=x=30:y=130:w=60:h=80:color=red:t=fill,drawbox=x=130:y=30:w=60:h=180:color=blue:t=fill,drawbox=x=230:y=90:w=60:h=120:color=green:t=fill', '-frames:v', '1', '-threads', '1', file('chart.png')])
media(['-f', 'lavfi', '-i', 'color=blue:s=160x120:d=1', '-c:v', 'libx264', '-threads', '1', '-pix_fmt', 'yuv420p', file('clip.mp4')])
media(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', file('tone.wav')])
writeFileSync(file('note.txt'), 'A local attachment preview.')
const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 320 240] >>']
let pdf = '%PDF-1.4\n'
const offsets = objects.map((object, index) => { const offset = pdf.length; pdf += `${index + 1} 0 obj\n${object}\nendobj\n`; return offset })
const xref = pdf.length
pdf += `xref\n0 4\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
writeFileSync(file('document.pdf'), pdf)
const clock = new SystemClock(), token = randomBytes(32).toString('hex')
const chat: Binding = {
  id: 'chat', version: '1', definition: { name: 'chat', description: 'Controlled UI acceptance' },
  resume: () => null,
  port: { input: true, output: true, limits: { messages: 64, bytes: 8_388_608, pending: 4 } },
  step: ({ messages }) => {
    if (messages.some(message => message.content === 'Fail this response')) throw new Error('Controlled response failure')
    return { state: null, consume: [], calls: [], wait: true, consumeMessages: messages.map(message => message.id),
      updates: messages.map(message => ({ kind: 'message', content: { type: 'response.completed', response: { id: 'reply:' + message.id,
        content: message.content === 'Continue after stopping' ? 'Continued in the same chat.' : message.content === 'Continue after failure' ? 'Recovered in the same chat.' : 'Attachments received.' } } })),
    }
  },
}
const machine = new Machine((await Control.open((await History.open(new MemoryStore(), () => 'client-ui')), new Bindings([chat]), clock, 2)))
const id = await machine.start('chat', undefined, [], { calls: 4, steps: 32, concurrency: 2, deadline: clock.now() + 180000 })
const cdp = process.env.BERRY_CLIENT_CDP
const { serveAssets } = await import(new URL('../clients/desktop/assets.mjs', import.meta.url).href)
const assets = cdp ? undefined : await serveAssets(resolve('clients/app/dist'), 0)
const client = assets?.url ?? 'http://127.0.0.1:17891'
const server = new Host(machine, { token, executionId: id, clientOrigin: client, entry: { target: 'chat', permissions: [], conversation: true },
  limits: { calls: 4, steps: 32, concurrency: 2, timeout: 180000 } }, clock)
const windowsPath = (path: string) => spawnSync('wslpath', ['-w', path], { encoding: 'utf8' }).stdout.trim()
try {
  const base = await server.listen()
  const files = ['chart.png', 'note.txt', 'document.pdf', 'clip.mp4', 'tone.wav'].map(file)
  const config = { client, machine: base, token, files: cdp ? files.map(windowsPath) : files,
    artifacts: cdp ? windowsPath(directory) : directory, ...(cdp ? { cdp } : {}) }
  writeFileSync(file('configuration.json'), JSON.stringify(config), { mode: 0o600 })
  const script = resolve('clients/app/scripts/verify.mjs')
  const node = cdp ? process.env.BERRY_WINDOWS_NODE : process.execPath
  if (!node) throw new Error('BERRY_WINDOWS_NODE is required for installed Windows acceptance')
  const child = spawn(node, cdp ? [windowsPath(script), windowsPath(file('configuration.json'))] : [script, file('configuration.json')], { stdio: 'inherit', timeout: 120000 })
  const status = await new Promise<number | null>((done, fail) => { child.once('error', fail); child.once('exit', done) })
  assert.equal(status, 0)
  assert.equal((await machine.read(id)).records.filter(record => record.direction === 'input').length, 1)
  const successor = machine.executions.find(execution => execution.previousExecutionId === id)!
  assert.ok(successor)
  assert.equal((await machine.read(successor.id)).records.filter(record => record.direction === 'input').length, 2)
  assert.equal(successor.outcome?.status, 'failed')
  const recovered = machine.executions.find(execution => execution.previousExecutionId === successor.id)!
  assert.ok(recovered)
  assert.equal((await machine.read(recovered.id)).records.filter(record => record.direction === 'input').length, 1)
  assert.deepEqual(readFileSync(file('downloaded.png')), readFileSync(file('chart.png')))
  console.log('Client UI passed: keyboard input, stop/fail/continue in one chat, Activity diagnostics, upload, media preview, download, themes, drafts and replay')
} finally { await server.close(); await assets?.close() }
