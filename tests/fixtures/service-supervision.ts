import assert from 'node:assert/strict'
import {fork} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {mkdir, readFile, writeFile} from 'node:fs/promises'
import {createServer} from 'node:http'
import {delimiter, dirname, join} from 'node:path'
import {LocalComputerResource} from '../../components/computer/resource.ts'
import {ProcessServiceDriver} from '../../components/computer/service.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {Workspace} from '../../adapters/workspace/workspace.ts'
import {MemoryStore} from '../../adapters/stores/memory.ts'
import {History} from '../../machine/history/history.ts'
import {State} from '../../machine/history/state.ts'
import {compose} from '../../composition/compose.ts'
import {Hosting} from '../../composition/hosting.ts'
import type {Clock} from '../../machine/control/clock.ts'
import type {Service} from '../../machine/services.ts'

// One machine root with real detached process owners and a real HTTP server.
// A host is the Berry runtime: it can quit in order, or die without warning
// when it runs as a child process that the witness kills.
export const environment = {...Object.fromEntries(['SystemRoot', 'TEMP', 'TMP'].flatMap(key => process.env[key] ? [[key, process.env[key]!]] : [])),
  PATH: dirname(process.execPath) + delimiter + (process.env.PATH ?? '')}
export const site = `import {appendFileSync} from 'node:fs'
import {createServer} from 'node:http'
appendFileSync('starts', process.pid + ' ' + process.ppid + '\\n')
createServer((request, response) => response.end('up ' + process.pid)).listen(Number(process.argv[2]), '127.0.0.1')`

export async function freePort(): Promise<number> {
  const reservation = createServer()
  await new Promise<void>(resolve => reservation.listen(0, '127.0.0.1', resolve))
  const port = (reservation.address() as {port: number}).port
  await new Promise<void>(resolve => reservation.close(() => resolve()))
  return port
}

export type Host = Awaited<ReturnType<typeof openHost>>
export async function openHost(root: string, records: readonly string[] = [], clock: Clock = new SystemClock(), before?: (hosting: Hosting) => Promise<void>) {
  const store = new MemoryStore(records), system = new SystemClock(), workspace = new Workspace(root)
  const computer = new LocalComputerResource('computer', environment, system, undefined, undefined, join(root, 'owners'))
  let hosting!: Hosting
  const machine = await compose(store, machine => {
    hosting = new Hosting(machine, clock, [new ProcessServiceDriver(machine, system, workspace, computer)])
    return hosting.bindings
  }, 2)
  await before?.(hosting)
  await hosting.resource.open!()
  let closing: Promise<void> | undefined
  return {store, machine, workspace, computer, hosting, services: hosting.services,
    image: () => Array.fromAsync(store.read()),
    close: () => closing ??= (async () => {
      try {await hosting.close()} finally {await machine.close(); await computer.close(); await workspace.close()}
    })()}
}

// Start through the agent-facing Tool, exactly as the Assistant does.
export async function startSite(host: Host, port: number, name = 'Amber Sector', args = ['serve.mjs', String(port)]): Promise<string> {
  const binding = host.hosting.bindings.find(binding => binding.id === 'machine.service.start')
  if (!binding || !('tool' in binding)) throw new Error('Missing machine.service.start')
  const receipt = await binding.tool.execute({name, command: 'node', args, cwd: 'site', url: `http://127.0.0.1:${port}/`},
    {id: randomUUID(), signal: AbortSignal.timeout(60000)}) as {isError: boolean; content: Service}
  assert.equal(receipt.isError, false, JSON.stringify(receipt.content))
  return receipt.content.id
}

export async function prepareSite(root: string): Promise<void> {
  await mkdir(join(root, 'site'), {recursive: true})
  await writeFile(join(root, 'site', 'serve.mjs'), site)
}

// The retained State record, edited as the History of an earlier release holds it.
export async function retainedEntries(records: readonly string[], update: (services: Record<string, unknown>[]) => Record<string, unknown>[]): Promise<string[]> {
  const store = new MemoryStore(records), history = await History.open(store, () => 'unused'), state = new State(history)
  const held = await state.get('machine.services', 'entries')
  await state.set('machine.services', 'entries', held.version, update((held.value ?? []) as Record<string, unknown>[]) as never)
  await history.close()
  return Array.fromAsync(store.read())
}
export const retained = (records: readonly string[], update: (service: Record<string, unknown>) => Record<string, unknown>) =>
  retainedEntries(records, services => services.map(update))

// A host in a child process: it starts the site, publishes its History image
// and then waits to be killed without any shutdown.
export async function crashingHost(root: string, port: number): Promise<{id: string; records: string[]}> {
  const child = fork(new URL(import.meta.url), ['--host', root, String(port)], {stdio: ['ignore', 'ignore', 'inherit', 'ipc']})
  try {
    const [message] = await once(child, 'message', {signal: AbortSignal.timeout(90000)}) as [{id: string; image: string}]
    const image = JSON.parse(await readFile(message.image, 'utf8')) as string[]
    return {id: message.id, records: image}
  } finally {
    child.kill('SIGKILL')
    if (child.exitCode === null && child.signalCode === null) await once(child, 'exit')
  }
}

if (process.argv[2] === '--host') {
  const [root, port] = [process.argv[3]!, Number(process.argv[4])]
  const host = await openHost(root)
  const id = await startSite(host, port)
  const image = join(root, 'image-' + randomUUID() + '.json')
  await writeFile(image, JSON.stringify(await host.image()))
  process.send!({id, image})
  setInterval(() => {}, 1 << 30)
}
