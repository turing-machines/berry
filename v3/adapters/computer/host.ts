import { spawn } from "node:child_process"
import type { ChildProcess } from "node:child_process"
import { chmod, mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { createHash } from "node:crypto"
import { fault } from "../../core/fault.ts"
import type { Bytes } from "../../core/codec.ts"
import type { ProcessId } from "../../core/process.ts"
import type { Computer, Process, ProcessEvent } from "../../ports/computer.ts"

/**
 * HostComputer (§7): operates the user's host computer inside an explicitly
 * configured workspace. Program bytes land in a private spool inside the
 * workspace and run with it as the working directory. The adapter owns
 * transport details only; it never writes RecordStore or BlobStore.
 */
export type HostComputerOptions = Readonly<{
  workspace: string
  /** Where program bytes spool before spawn; outside the workspace so the
   * working directory holds only what programs put there. Defaults to a
   * hidden directory inside the workspace. */
  spool?: string
  env?: Readonly<{ [name: string]: string }>
  stopGraceMs?: number
}>

class EventQueue {
  private readonly items: ProcessEvent[] = []
  private closed = false
  private waiter: (() => void) | undefined

  push(event: ProcessEvent): void {
    if (this.closed) return
    this.items.push(event)
    this.waiter?.()
  }

  close(): void {
    this.closed = true
    this.waiter?.()
  }

  async *drain(signal: AbortSignal): AsyncIterable<ProcessEvent> {
    for (;;) {
      if (this.items.length > 0) {
        yield this.items.shift()!
        continue
      }
      if (this.closed) return
      if (signal.aborted) return
      await new Promise<void>((resolve) => {
        this.waiter = resolve
        signal.addEventListener("abort", () => resolve(), { once: true })
      })
      this.waiter = undefined
    }
  }
}

class HostProcess implements Process {
  private readonly child: ChildProcess
  private readonly queue = new EventQueue()
  private readonly graceMs: number
  private consumed = false
  private stdinClosed = false
  private exited = false

  constructor(child: ChildProcess, graceMs: number) {
    this.child = child
    this.graceMs = graceMs
    child.stdout?.on("data", (chunk: Buffer) => {
      this.queue.push({ kind: "stdout", bytes: new Uint8Array(chunk) })
    })
    child.stderr?.on("data", (chunk: Buffer) => {
      this.queue.push({ kind: "stderr", bytes: new Uint8Array(chunk) })
    })
    child.on("close", (code, signal) => {
      this.exited = true
      this.queue.push({ kind: "exit", code, signal })
      this.queue.close()
    })
    child.on("error", () => {
      // Spawn-time errors surface through exec(); stream errors end the
      // drain without an exit, which ProcessSession records as lost.
      if (!this.exited) this.queue.close()
    })
  }

  async writeStdin(bytes: Bytes, signal: AbortSignal): Promise<number> {
    if (this.stdinClosed || this.exited || this.child.stdin === null) {
      throw fault("process_stdin_closed", {})
    }
    const stdin = this.child.stdin
    await new Promise<void>((resolve, reject) => {
      const onAbort = (): void => reject(fault("call_interrupted", {}))
      signal.addEventListener("abort", onAbort, { once: true })
      stdin.write(Buffer.from(bytes), (error) => {
        signal.removeEventListener("abort", onAbort)
        if (error) reject(error)
        else resolve()
      })
    })
    return bytes.byteLength
  }

  async closeStdin(): Promise<void> {
    if (this.stdinClosed) return
    this.stdinClosed = true
    await new Promise<void>((resolve) => {
      if (this.child.stdin === null) resolve()
      else this.child.stdin.end(() => resolve())
    })
  }

  events(signal: AbortSignal): AsyncIterable<ProcessEvent> {
    if (this.consumed) {
      throw fault("process_events_consumed", { expected: "exactly one drain (ProcessSession)" })
    }
    this.consumed = true
    return this.queue.drain(signal)
  }

  async stop(): Promise<void> {
    await this.closeStdin()
    if (this.exited) return
    this.child.kill("SIGTERM")
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        if (!this.exited) this.child.kill("SIGKILL")
        resolve()
      }, this.graceMs)
      this.child.on("close", () => {
        clearTimeout(timer)
        resolve()
      })
    })
  }
}

export class HostComputer implements Computer {
  private readonly options: HostComputerOptions
  /** Both roots resolve to absolute paths at construction: spawn resolves a
   * relative program path against the child's cwd, not ours, so a
   * caller-relative workspace must never reach spawn. */
  private readonly workspace: string
  private readonly spool: string
  private readonly issued = new Set<string>()

  constructor(options: HostComputerOptions) {
    this.options = options
    this.workspace = resolve(options.workspace)
    this.spool = resolve(options.spool ?? join(options.workspace, ".spool"))
  }

  async exec(id: ProcessId, program: Bytes, args: readonly string[], signal: AbortSignal): Promise<Process> {
    // Never associate the same ProcessId with two processes (§7).
    if (this.issued.has(id)) {
      throw fault("process_id_active", { process: id })
    }
    this.issued.add(id)

    await mkdir(this.spool, { recursive: true })
    // Hermetic execution semantics: an empty manifest stops Node's ancestor
    // package.json walk, so a spooled program's module kind comes from its
    // own syntax, never from whatever tree the spool happens to live in.
    await writeFile(join(this.spool, "package.json"), "{}\n", { flag: "wx" }).catch(() => {})
    const hash = createHash("sha256").update(program).digest("hex").slice(0, 16)
    const path = join(this.spool, hash)
    await writeFile(path, program)
    await chmod(path, 0o755)

    const child = spawn(path, args, {
      cwd: this.workspace,
      env: { ...process.env, ...this.options.env },
      stdio: ["pipe", "pipe", "pipe"],
      signal,
    })
    await new Promise<void>((resolve, reject) => {
      child.once("spawn", () => resolve())
      child.once("error", (error) => reject(fault("process_spawn_failed", { detail: error.message })))
    })
    return new HostProcess(child, this.options.stopGraceMs ?? 3000)
  }
}
