import { spawn, type ChildProcess } from 'node:child_process'
import { rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, parse, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const app = resolve(root, 'app')
const fresh = process.argv.includes('--fresh')
const data = resolve(root, process.env.BERRY_DATA ?? '.berry')

requireEnv('OPENROUTER_API_KEY')
requireEnv('BERRY_MODEL')

if (fresh) {
  assertResetTarget(data)
  await rm(data, { recursive: true, force: true })
  process.stdout.write(`[dev] reset machine at ${data}\n`)
}

const children: ChildProcess[] = []
const closed = new WeakSet<ChildProcess>()
let stopping = false

start('server', process.execPath, [
  '--experimental-strip-types',
  resolve(root, 'composition/server-main.ts'),
], root, {
  ...process.env,
  BERRY_DATA: data,
})

const appEnv = {
  ...process.env,
  EXPO_PUBLIC_BERRY_URL: process.env.EXPO_PUBLIC_BERRY_URL ?? localServerUrl(),
  EXPO_PUBLIC_BERRY_HEAD: process.env.EXPO_PUBLIC_BERRY_HEAD ?? 'root',
  EXPO_PUBLIC_BERRY_TOKEN: process.env.EXPO_PUBLIC_BERRY_TOKEN ?? process.env.BERRY_TOKEN ?? '',
}

process.stdout.write(`[dev] API: ${localServerUrl()}\n`)
process.stdout.write('[dev] App: http://localhost:8081\n')
start('app', npmCommand(), ['start', '--', '--web'], app, appEnv)

process.once('SIGINT', () => void shutdown(0))
process.once('SIGTERM', () => void shutdown(0))

function start(
  label: string,
  command: string,
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
): ChildProcess {
  const child = spawn(command, args, {
    cwd,
    env,
    stdio: 'inherit',
    detached: process.platform !== 'win32',
  })
  children.push(child)
  child.once('exit', (code, signal) => void childStopped(label, code, signal))
  child.once('close', () => closed.add(child))
  child.once('error', (error) => {
    process.stderr.write(`[dev] ${label} failed to start: ${error.message}\n`)
    void shutdown(1)
  })
  return child
}

async function childStopped(label: string, code: number | null, signal: NodeJS.Signals | null): Promise<void> {
  if (stopping) return
  const status = signal === null ? `code ${code ?? 1}` : signal
  process.stderr.write(`[dev] ${label} stopped (${status}); stopping dev session\n`)
  await shutdown(code ?? (signal === null ? 1 : 0))
}

async function shutdown(code: number): Promise<void> {
  if (stopping) return
  stopping = true
  process.stdout.write('[dev] stopping server and app\n')

  for (const child of children) signalTree(child, 'SIGTERM')

  const exits = Promise.all(children.map(waitForExit))
  let timer: NodeJS.Timeout | undefined
  const grace = new Promise<void>((done) => {
    timer = setTimeout(done, 5_000)
  })
  await Promise.race([exits, grace])
  if (timer !== undefined) clearTimeout(timer)

  // A launcher can exit before one of its grandchildren. Signal the original
  // process groups once more so Metro workers cannot survive the dev session.
  for (const child of children) signalTree(child, 'SIGKILL')
  await exits
  process.exitCode = code
}

function waitForExit(child: ChildProcess): Promise<void> {
  if (closed.has(child) || child.pid === undefined) return Promise.resolve()
  return new Promise((done) => child.once('close', () => done()))
}

function signalTree(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid === undefined) return
  try {
    if (process.platform === 'win32') child.kill(signal)
    else process.kill(-child.pid, signal)
  } catch (error) {
    if (!isMissingProcess(error)) throw error
  }
}

function isMissingProcess(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ESRCH'
}

function localServerUrl(): string {
  const port = process.env.BERRY_PORT ?? '8787'
  return `http://127.0.0.1:${port}`
}

function npmCommand(): string {
  return process.platform === 'win32' ? 'npm.cmd' : 'npm'
}

function requireEnv(name: string): void {
  const value = process.env[name]
  if (value === undefined || value.length === 0) throw new Error(`Missing ${name}`)
}

function assertResetTarget(target: string): void {
  const parsed = parse(target)
  const forbidden = new Set([
    parsed.root,
    resolve(homedir()),
    root,
    resolve(root, '..'),
  ])
  if (forbidden.has(target) || dirname(target) === parsed.root || basename(target).length === 0) {
    throw new Error(`Refusing to reset unsafe BERRY_DATA: ${target}`)
  }
}
