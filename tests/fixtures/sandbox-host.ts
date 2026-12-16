import {serveTunnel} from '../../adapters/sandbox/tunnel.ts'
import {spawn, type ChildProcess} from 'node:child_process'
import {createServer, type Socket} from 'node:net'
import type {ServerHttp2Session} from 'node:http2'
import {mkdtemp, mkdir, rm} from 'node:fs/promises'
import {tmpdir, homedir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
import type {TestContext} from 'node:test'
import type {SandboxEndpoint} from '../../adapters/sandbox/connection.ts'
import {sandboxContract} from '../../adapters/sandbox/wire.ts'
import {utf8Locale} from '../../adapters/secrets/environment.ts'

// The host's side of the contract without a container engine: one worker per
// admitted connection, with its own home, alive exactly as long as the stream.
export async function sandboxHost(t: {after(fn: () => Promise<void>): void}, admitted: string, account: readonly string[] = [],
  tunnel?: Readonly<{arrived(): void; ready: Promise<void>}>) {
  const root = await mkdtemp(join(tmpdir(), 'berry-sandbox-host-')), socket = join(root, 'sandbox.sock'), home = join(root, 'home')
  await mkdir(home)
  const workers: ChildProcess[] = [], connections: Socket[] = [], tunnels: ServerHttp2Session[] = []
  const server = createServer(connection => {
    connections.push(connection)
    connection.on('error', () => connection.destroy())
    connection.once('data', async chunk => {
      const header = JSON.parse(chunk.toString('utf8'))
      if (header.contract !== sandboxContract || header.scope !== admitted) {
        connection.end(JSON.stringify({contract: sandboxContract, error: 'This runtime is not placed on this host'}) + '\n'); return
      }
      if (header.operation === 'check') {
        connection.end(JSON.stringify({contract: sandboxContract, ready: true, tenantIsolation: false}) + '\n')
        return
      }
      if (header.operation === 'tunnel') {
        if (tunnel) {tunnel.arrived(); await tunnel.ready}
        if (connection.destroyed) return
        connection.write(JSON.stringify({contract: sandboxContract, ready: true}) + '\n')
        tunnels.push(serveTunnel(connection))
        return
      }
      const command = [...account, process.execPath, fileURLToPath(new URL('../../adapters/computer/host-worker.ts', import.meta.url))]
      const worker = spawn(command[0]!, command.slice(1),
        // The tunnel and its worker resolve the same Computer's application sockets.
        {env: {PATH: process.env.PATH!, HOME: home, LANG: utf8Locale, TMPDIR: tmpdir(),
          PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(homedir(), '.cache', 'ms-playwright')},
          stdio: ['pipe', 'pipe', 'ignore']})
      workers.push(worker)
      // EOF starts helper cleanup; its output stays open until the worker exits.
      connection.allowHalfOpen = true
      connection.write(JSON.stringify({contract: sandboxContract, ready: true, tenantIsolation: false}) + '\n')
      connection.pipe(worker.stdin!); worker.stdout!.pipe(connection, {end: false})
      connection.once('close', () => worker.stdin!.end())
      worker.once('close', () => connection.end())
    })
  })
  await new Promise<void>(resolve => server.listen(socket, resolve))
  t.after(async () => {
    for (const connection of connections) connection.destroy()
    await new Promise<void>(resolve => server.close(() => resolve()))
    await Promise.all(workers.map(worker => worker.exitCode === null && worker.signalCode === null ? new Promise(resolve => worker.once('close', resolve)) : undefined))
    await rm(root, {recursive: true, force: true})
  })
  return {socket, home, workers, connections, tunnels}
}

// Hosted execution uses Linux resources. The same format witness runs at both
// placements here; this proves transport and native SDK behavior, not a deployed
// pool's container image or account provisioning.
export const nativeComputerPlacements = process.platform === 'linux' ? ['local', 'sandbox'] as const : ['local'] as const

export async function nativeComputer(t: TestContext, placement: typeof nativeComputerPlacements[number]):
  Promise<{sandboxEndpoint?: SandboxEndpoint}> {
  if (placement === 'local') return {}
  const scope = randomUUID(), host = await sandboxHost(t, scope)
  t.after(() => {
    assert.ok(host.workers.length, 'Native operations must start the selected remote Computer')
    assert.notEqual(host.home, homedir(), 'The isolated worker must have its own home')
  })
  return {sandboxEndpoint: {socket: host.socket, scope}}
}
