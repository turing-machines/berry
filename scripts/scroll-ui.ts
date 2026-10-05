import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {mkdtempSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {spawn, spawnSync} from 'node:child_process'
import {EventEmitter, on} from 'node:events'
import {Host} from '../composition/host.ts'
import {Machine} from '../machine/machine.ts'
import {History} from '../machine/history/history.ts'
import {Control} from '../machine/control/control.ts'
import {Bindings} from '../machine/control/bindings.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import type {Binding} from '../machine/control/step.ts'
import type {HostChannel} from '../server/channel.ts'

const directory = mkdtempSync(join(tmpdir(), 'berry-scroll-ui-'))
console.log(directory)
const clock = new SystemClock(), token = randomBytes(32).toString('hex')
const echo: Binding = {id: 'echo', version: '1', tool: {
  definition: {name: 'echo', description: 'Controlled feed observation.'},
  async execute(input) {return {isError: false, content: String(input)}},
}}
const chat: Binding = {
  id: 'chat', version: '1', definition: {name: 'chat', description: 'Controlled feed acceptance'}, resume: () => null,
  port: {input: true, output: true, limits: {messages: 4096, bytes: 8388608, pending: 8}},
  step: ({messages, results}) => ({state: null, consume: results.map(result => result.id),
    consumeMessages: messages.map(message => message.id), wait: true,
    calls: messages.flatMap(message => Array.from({length: 24}, (_, index) => ({target: 'echo',
      args: `${String(message.content)} reply ${index + 1}\n` + 'A retained line of conversation.\n'.repeat(6)}))),
    updates: results.map(result => ({kind: 'message', content: {type: 'response.completed',
      response: {id: result.id, content: result.outcome.content}}})),
  }),
}
const machine = new Machine(await Control.open(await History.open(new MemoryStore(), () => 'scroll-ui'), new Bindings([chat, echo]), clock, 4))
// Controlled observations exercise the same SSE feed and one growing Text node
// as process output, without starting a process or paid inference for a UI test.
let lines = 40
const changes = new EventEmitter()
const output = () => ({items: [{id: 'output', name: 'Output feed', driver: 'process', desired: 'running', status: 'running',
  observation: {stdout: Array.from({length: lines}, (_, index) => `Output line ${index + 1}`).join('\n')}}]})
const resource: HostChannel = {name: 'services', read: async () => output(),
  send: async () => {lines += 40; changes.emit('change'); return output()},
  async *subscribe(signal) {
    const updates = on(changes, 'change', {signal})
    try {yield output(); for await (const _ of updates) yield output()}
    finally {await updates.return?.()}
  },
}
const desktop = process.env.BERRY_DESKTOP_EXECUTABLE
const {serveAssets} = await import(new URL('../clients/desktop/assets.mjs', import.meta.url).href)
const assets = desktop ? undefined : await serveAssets(resolve('clients/app/dist'), 0)
const client = assets?.url ?? 'http://127.0.0.1:17891'
const server = new Host(machine, {token, clientOrigin: client, entry: {target: 'chat', permissions: ['echo'], conversation: true},
  limits: {calls: 256, steps: 1024, concurrency: 4, timeout: 180000}}, clock, [resource])
try {
  const translate = desktop && process.platform !== 'win32' ? (path: string) => {
    const result = spawnSync('wslpath', ['-w', path], {encoding: 'utf8'})
    assert.equal(result.status, 0)
    return result.stdout.trim()
  } : (path: string) => path
  const configuration = join(directory, 'configuration.json')
  writeFileSync(configuration, JSON.stringify({client, machine: await server.listen(), token, artifacts: translate(directory),
    ...(desktop ? {executable: desktop} : {})}), {mode: 0o600})
  const node = desktop ? process.env.BERRY_WINDOWS_NODE : process.execPath
  if (!node) throw new Error('BERRY_WINDOWS_NODE is required for installed Windows acceptance')
  const child = spawn(node, [translate(resolve('clients/app/scripts/scroll.mjs')), translate(configuration)], {stdio: 'inherit', timeout: 120000})
  assert.equal(await new Promise((done, fail) => {child.once('error', fail); child.once('exit', done)}), 0)
} finally {await server.close(); await assets?.close()}
