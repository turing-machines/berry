import { createHash } from 'node:crypto'
import { mkdir, open, unlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'

import type { ProcessId } from '../../core/block.ts'
import { copyBytes, type Bytes } from '../../core/codec.ts'
import { invariant } from '../../core/fault.ts'
import type { Computer, Process, ProcessEvent } from '../../ports/computer.ts'

export class HostComputer implements Computer {
  readonly workspace: string
  private readonly used = new Set<ProcessId>()

  constructor(workspace: string) {
    this.workspace = resolve(workspace)
  }

  async exec(id: ProcessId, program: Bytes, args: readonly string[], signal: AbortSignal): Promise<Process> {
    invariant(!this.used.has(id), 'process_id_used')
    this.used.add(id)
    const directory = join(this.workspace, '.berry-v2', 'programs')
    await mkdir(directory, { recursive: true })
    const digest = createHash('sha256').update(id).digest('hex')
    const file = join(directory, digest)
    const handle = await open(file, 'wx', 0o700)
    try {
      await handle.writeFile(copyBytes(program))
      await handle.sync()
      await handle.chmod(0o700)
    } finally {
      await handle.close()
    }

    let child: ChildProcessWithoutNullStreams
    try {
      child = spawn(file, [...args], {
        cwd: this.workspace,
        env: globalThis.process.env,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      await new Promise<void>((resolveSpawn, reject) => {
        const onSpawn = (): void => {
          child.off('error', onError)
          resolveSpawn()
        }
        const onError = (error: Error): void => {
          child.off('spawn', onSpawn)
          reject(error)
        }
        child.once('spawn', onSpawn)
        child.once('error', onError)
      })
    } catch (error) {
      await unlink(file).catch(() => undefined)
      throw error
    }
    const running = new HostProcess(child, file)
    if (signal.aborted) await running.stop()
    else signal.addEventListener('abort', () => void running.stop(), { once: true })
    return running
  }
}

class HostProcess implements Process {
  private readonly child: ChildProcessWithoutNullStreams
  private readonly file: string
  private readonly queue = new EventQueue()
  private consumed = false
  private stdinOpen = true

  constructor(child: ChildProcessWithoutNullStreams, file: string) {
    this.child = child
    this.file = file
    child.stdout.on('data', (chunk: Buffer) => this.queue.push({ kind: 'stdout', bytes: copyBytes(chunk) }))
    child.stderr.on('data', (chunk: Buffer) => this.queue.push({ kind: 'stderr', bytes: copyBytes(chunk) }))
    child.once('exit', (code, signal) => {
      this.stdinOpen = false
      this.queue.push({ kind: 'exit', code, signal })
      this.queue.close()
      void unlink(this.file).catch(() => undefined)
    })
  }

  async writeStdin(bytes: Bytes, signal: AbortSignal): Promise<number> {
    invariant(this.stdinOpen && !signal.aborted, 'process_stdin_closed')
    const copy = copyBytes(bytes)
    await new Promise<void>((resolveWrite, reject) => {
      const aborted = (): void => reject(signal.reason ?? new Error('aborted'))
      signal.addEventListener('abort', aborted, { once: true })
      this.child.stdin.write(copy, (error) => {
        signal.removeEventListener('abort', aborted)
        if (error) reject(error)
        else resolveWrite()
      })
    })
    return copy.byteLength
  }

  async closeStdin(): Promise<void> {
    if (!this.stdinOpen) return
    this.stdinOpen = false
    await new Promise<void>((resolveClose) => this.child.stdin.end(resolveClose))
  }

  async *events(_signal: AbortSignal): AsyncIterable<ProcessEvent> {
    invariant(!this.consumed, 'process_events_already_consumed')
    this.consumed = true
    yield* this.queue.read()
  }

  async stop(): Promise<void> {
    if (this.child.exitCode !== null || this.child.signalCode !== null) return
    this.stdinOpen = false
    this.child.kill('SIGKILL')
  }
}

class EventQueue {
  private readonly events: ProcessEvent[] = []
  private readonly waiters: Array<() => void> = []
  private ended = false

  push(event: ProcessEvent): void {
    invariant(!this.ended, 'process_event_after_exit')
    this.events.push(event)
    this.waiters.shift()?.()
  }

  close(): void {
    this.ended = true
    for (const wake of this.waiters.splice(0)) wake()
  }

  async *read(): AsyncIterable<ProcessEvent> {
    while (!this.ended || this.events.length > 0) {
      const event = this.events.shift()
      if (event !== undefined) {
        yield event
        continue
      }
      await new Promise<void>((resolveWait) => this.waiters.push(resolveWait))
    }
  }
}
