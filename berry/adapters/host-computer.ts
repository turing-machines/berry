import { spawn, spawnSync } from "node:child_process"
import type { ChildProcessByStdio } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs"
import { resolve, join } from "node:path"
import type { Readable, Writable } from "node:stream"
import { Address } from "../memory/address.ts"
import type { Computer as ComputerPort, ComputerEvent, ComputerLaunch, ComputerProcess } from "../world/computer.ts"

const ISOLATOR = "bwrap"

export type HostComputerOptions = Readonly<{
  root: string
  programs?: string
  temporary?: string
  environment: Readonly<Record<string, string | undefined>>
  hidden?: readonly string[]
  isolated?: boolean
  terminationGraceMs?: number
}>

/** Host-process implementation of the external Computer boundary. */
export class HostComputer implements ComputerPort {
  readonly #root: string
  readonly #environment: Readonly<Record<string, string | undefined>>
  readonly #programs: string
  readonly #temporary: string | undefined
  readonly #hidden: readonly string[]
  readonly #isolated: boolean
  readonly #grace: number
  #materialization = 0

  constructor(options: HostComputerOptions) {
    const root = resolve(options.root)
    mkdirSync(root, { recursive: true })
    this.#root = realpathSync(root)
    if (options.temporary !== undefined) {
      const temporary = resolve(options.temporary)
      mkdirSync(temporary, { recursive: true })
      this.#temporary = realpathSync(temporary)
      if (!this.#inside(this.#temporary)) throw new Error("Computer temporary directory escapes the workspace")
    }
    const programs = resolve(options.programs ?? join(this.#root, ".programs"))
    mkdirSync(programs, { recursive: true })
    this.#programs = realpathSync(programs)
    this.#environment = { ...options.environment }
    this.#hidden = (options.hidden ?? []).map((path) => resolve(path)).filter(existsSync)
    this.#isolated = options.isolated ?? true
    this.#grace = options.terminationGraceMs ?? 2_000
    if (!Number.isSafeInteger(this.#grace) || this.#grace <= 0) throw new Error("terminationGraceMs must be a positive integer")
    if (this.#isolated && !HostComputer.isolationAvailable()) throw new Error("Computer isolation is unavailable; install bubblewrap or explicitly compose isolated: false")
  }

  static isolationAvailable(): boolean {
    try {
      return spawnSync(ISOLATOR, ["--ro-bind", "/", "/", "--", "/bin/true"], { stdio: "ignore", timeout: 5_000 }).status === 0
    } catch {
      return false
    }
  }

  async spawn(launch: ComputerLaunch, lifetime: AbortSignal): Promise<ComputerProcess> {
    const cwd = this.#cwd(launch.cwd)
    const argv = launch.kind === "command"
      ? ["/bin/sh", "-lc", launch.command]
      : [this.#program(launch.bytes), ...launch.args]
    const command = this.#isolated ? this.#isolatedCommand(cwd, argv) : argv
    const child = spawn(command[0] as string, command.slice(1), {
      cwd,
      env: this.#environment,
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
    })
    const process = new HostProcess(child, this.#grace)
    await new Promise<void>((ready, reject) => {
      child.once("spawn", ready)
      child.once("error", reject)
    })
    const abort = (): void => process.terminate()
    if (lifetime.aborted) abort()
    else {
      lifetime.addEventListener("abort", abort, { once: true })
      child.once("close", () => lifetime.removeEventListener("abort", abort))
    }
    return process
  }

  #cwd(value?: string): string {
    const requested = resolve(this.#root, value ?? ".")
    if (!this.#inside(requested)) throw new Error("computer cwd escapes the workspace")
    let cwd: string
    try {
      cwd = realpathSync(requested)
    } catch {
      throw new Error("computer cwd does not exist")
    }
    if (!this.#inside(cwd)) throw new Error("computer cwd escapes the workspace")
    return cwd
  }

  #inside(path: string): boolean {
    return path === this.#root || path.startsWith(`${this.#root}/`)
  }

  #program(bytes: Uint8Array): string {
    const path = join(this.#programs, Address.derive("blob", bytes).digest)
    const temporary = `${path}.tmp-${this.#materialization++}`
    writeFileSync(temporary, bytes, { flag: "wx" })
    chmodSync(temporary, 0o755)
    renameSync(temporary, path)
    return path
  }

  #isolatedCommand(cwd: string, argv: readonly string[]): readonly string[] {
    const hiddenDirectories = this.#hidden.filter((path) => statSync(path).isDirectory())
    return [
      ISOLATOR,
      "--ro-bind", "/", "/",
      "--dev", "/dev",
      "--proc", "/proc",
      ...this.#hidden.flatMap((path) => hiddenDirectories.includes(path) ? ["--tmpfs", path] : ["--ro-bind", "/dev/null", path]),
      "--bind", this.#root, this.#root,
      ...(this.#temporary === undefined ? [] : ["--bind", this.#temporary, "/tmp"]),
      "--ro-bind", this.#programs, this.#programs,
      ...hiddenDirectories.flatMap((path) => ["--remount-ro", path]),
      "--chdir", cwd,
      "--die-with-parent",
      "--",
      ...argv,
    ]
  }
}

class HostProcess implements ComputerProcess {
  readonly #child: ChildProcessByStdio<Writable, Readable, Readable>
  readonly #queue: ComputerEvent[] = []
  #notify: (() => void) | undefined
  #done = false
  #stopped = false
  readonly #grace: number

  constructor(child: ChildProcessByStdio<Writable, Readable, Readable>, grace: number) {
    this.#child = child
    this.#grace = grace
    child.stdout.on("data", (bytes: Buffer) => this.#push({ kind: "stdout", bytes: new Uint8Array(bytes) }))
    child.stderr.on("data", (bytes: Buffer) => this.#push({ kind: "stderr", bytes: new Uint8Array(bytes) }))
    child.on("error", (error) => this.#push({ kind: "stderr", bytes: new TextEncoder().encode(`${String(error)}\n`) }))
    child.once("close", (code, signal) => {
      this.#push({ kind: "exit", code, signal })
      this.#done = true
      this.#notify?.()
    })
  }

  write(bytes: Uint8Array, signal?: AbortSignal): Promise<number> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted === true) {
        reject(new DOMException("stdin write aborted", "AbortError"))
        return
      }
      let settled = false
      const finish = (error?: Error | null): void => {
        if (settled) return
        settled = true
        signal?.removeEventListener("abort", abort)
        if (error !== undefined && error !== null) reject(error)
        else resolve(bytes.length)
      }
      const abort = (): void => finish(new DOMException("stdin write aborted", "AbortError"))
      signal?.addEventListener("abort", abort, { once: true })
      this.#child.stdin.write(Buffer.from(bytes), finish)
    })
  }

  close(): Promise<void> {
    if (this.#child.stdin.destroyed || this.#child.stdin.writableEnded) return Promise.resolve()
    return new Promise((resolve) => this.#child.stdin.end(resolve))
  }

  events(): AsyncIterable<ComputerEvent> {
    const session = this
    return (async function* () {
      for (;;) {
        while (session.#queue.length > 0) {
          const event = session.#queue.shift() as ComputerEvent
          yield event
          if (event.kind === "exit") return
        }
        if (session.#done) return
        await new Promise<void>((resolve) => { session.#notify = resolve })
        session.#notify = undefined
      }
    })()
  }

  stop(): Promise<void> {
    this.#signal(this.#stopped ? "SIGKILL" : "SIGTERM")
    this.#stopped = true
    return Promise.resolve()
  }

  terminate(): void {
    if (this.#done) return
    this.#signal("SIGTERM")
    // A PID is recyclable host authority. The patience wall may fire only
    // while this exact child is still live; a stale timer once killed an
    // unrelated process group that inherited the numeric pid.
    const timer = setTimeout(() => {
      if (!this.#done) this.#signal("SIGKILL")
    }, this.#grace)
    timer.unref()
    this.#child.once("close", () => clearTimeout(timer))
  }

  #push(event: ComputerEvent): void {
    this.#queue.push(event)
    this.#notify?.()
  }

  #signal(signal: NodeJS.Signals): void {
    try {
      if (this.#child.pid === undefined) throw new Error("child has no process id")
      process.kill(-this.#child.pid, signal)
    } catch {
      this.#child.kill(signal)
    }
  }
}
