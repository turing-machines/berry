import { encodeUtf8 } from "../utils/utf8.ts"
import { spawn, spawnSync, type ChildProcessByStdio } from "node:child_process"
import { existsSync, mkdirSync, readdirSync, realpathSync, statSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import type { Readable, Writable } from "node:stream"
import type { Computer, ComputerEvent, ComputerLaunch, ComputerProcess } from "../world/computer.ts"

const ISOLATOR = "bwrap"
const ISOLATOR_ARGS_FD = 3
const SANDBOX_WORKSPACE = "/workspace"
const SPECIAL_ROOTS = new Set(["/dev", "/proc", "/tmp", SANDBOX_WORKSPACE])
const EPILOGUE = '"$@"; rc=$?; set -- /proc/[0-9]*; left=$(($# - 2)); if [ "$left" -gt 0 ]; then printf "\\n[%s process(es) this command started were still running and end with it]\\n" "$left" >&2; fi; exit $rc\n'

export type HostComputerOptions = Readonly<{
  root: string
  temporary?: string
  environment: Readonly<Record<string, string | undefined>>
  hidden?: readonly string[]
  isolated?: boolean
  terminationGraceMs?: number
}>

/** A host adapter for the graph-blind Computer port. */
export class HostComputer implements Computer {
  readonly #root: string
  readonly #temporary: string | undefined
  readonly #environment: Readonly<Record<string, string | undefined>>
  readonly #hidden: readonly string[]
  readonly #isolated: boolean
  readonly #grace: number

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
    this.#environment = { PYTHONUNBUFFERED: "1", ...options.environment }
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
    const argv = ["/bin/bash", "-o", "pipefail", "-lc", launch.command]
    const isolated = this.#isolated ? this.#isolate(cwd, argv) : undefined
    const child = spawn(isolated === undefined ? argv[0] as string : ISOLATOR, isolated === undefined ? argv.slice(1) : ["--args", String(ISOLATOR_ARGS_FD), "--", ...isolated.command], {
      cwd,
      env: this.#isolated
        ? { ...this.#environment, HOME: SANDBOX_WORKSPACE, ...(this.#temporary === undefined ? {} : { TMPDIR: "/tmp" }), ...launch.environment, BERRY_REQUEST: launch.request }
        : { ...this.#environment, ...launch.environment, BERRY_REQUEST: launch.request },
      detached: true,
      stdio: isolated === undefined ? ["pipe", "pipe", "pipe"] : ["pipe", "pipe", "pipe", "pipe"],
    }) as ChildProcessByStdio<Writable, Readable, Readable>
    if (isolated !== undefined) {
      const options = child.stdio[ISOLATOR_ARGS_FD] as Writable
      options.on("error", () => undefined)
      options.end(Buffer.concat(isolated.options.map((word) => Buffer.from(`${word}\0`))))
    }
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

  /** Without isolation the host is the sandbox: any existing directory may be the working directory, as in the shell. */
  #cwd(value?: string): string {
    const spoken = value ?? "."
    if (!this.#isolated) {
      try { return realpathSync(resolve(this.#root, spoken)) } catch { throw new Error("computer cwd does not exist") }
    }
    const taught = Object.entries(this.#spellings()).sort(([left], [right]) => right.length - left.length)
      .find(([name]) => spoken === name || spoken.startsWith(`${name}/`))
    const named = taught === undefined ? spoken : `${taught[1]}${spoken.slice(taught[0].length)}`
    const requested = resolve(this.#root, named)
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

  #spellings(): Readonly<Record<string, string>> {
    if (!this.#isolated) return {}
    return { [SANDBOX_WORKSPACE]: this.#root, ...(this.#temporary === undefined ? {} : { "/tmp": this.#temporary }) }
  }

  #isolate(cwd: string, argv: readonly string[]): Readonly<{ options: readonly string[]; command: readonly string[] }> {
    const hiddenDirectories = this.#hidden.filter((path) => statSync(path).isDirectory())
    const roots = readdirSync("/").map((name) => resolve("/", name)).filter((path) => !SPECIAL_ROOTS.has(path))
    const options = [
      "--tmpfs", "/",
      ...roots.flatMap((path) => ["--ro-bind", path, path]),
      "--dev", "/dev",
      "--proc", "/proc",
      ...this.#hidden.flatMap((path) => hiddenDirectories.includes(path) ? ["--tmpfs", path] : ["--ro-bind", "/dev/null", path]),
      "--bind", this.#root, SANDBOX_WORKSPACE,
      ...(this.#temporary === undefined ? ["--dir", "/tmp"] : ["--bind", this.#temporary, "/tmp"]),
      ...hiddenDirectories.flatMap((path) => ["--remount-ro", path]),
      "--remount-ro", "/",
      "--chdir", join(SANDBOX_WORKSPACE, relative(this.#root, cwd)),
      "--unshare-pid",
      "--die-with-parent",
    ]
    return { options, command: ["/bin/sh", "-c", EPILOGUE, "berry-command", ...argv] }
  }
}

class HostProcess implements ComputerProcess {
  readonly #child: ChildProcessByStdio<Writable, Readable, Readable>
  readonly #queue: ComputerEvent[] = []
  readonly #closed: Promise<void>
  readonly #grace: number
  #notify: (() => void) | undefined
  #done = false
  #terminating = false
  #stdinClosed = false

  constructor(child: ChildProcessByStdio<Writable, Readable, Readable>, grace: number) {
    this.#child = child
    this.#grace = grace
    child.stdout.on("data", (bytes: Buffer) => this.#push({ kind: "stdout", bytes: new Uint8Array(bytes) }))
    child.stderr.on("data", (bytes: Buffer) => this.#push({ kind: "stderr", bytes: new Uint8Array(bytes) }))
    child.on("error", (error) => this.#push({ kind: "stderr", bytes: encodeUtf8(`${String(error)}\n`) }))
    this.#closed = new Promise((resolve) => {
      child.once("close", (code, signal) => {
        this.#push({ kind: "exit", code, signal })
        this.#done = true
        this.#notify?.()
        resolve()
      })
    })
  }

  async *events(): AsyncIterable<ComputerEvent> {
    for (;;) {
      while (this.#queue.length > 0) {
        const event = this.#queue.shift() as ComputerEvent
        yield event
        if (event.kind === "exit") return
      }
      if (this.#done) return
      await new Promise<void>((resolve) => { this.#notify = resolve })
      this.#notify = undefined
    }
  }

  write(bytes: Uint8Array, signal?: AbortSignal): Promise<number> {
    if (this.#stdinClosed || this.#done) return Promise.reject(new Error("process stdin is closed"))
    signal?.throwIfAborted()
    return new Promise((resolve, reject) => {
      const abort = (): void => reject(signal?.reason)
      signal?.addEventListener("abort", abort, { once: true })
      this.#child.stdin.write(bytes, (error) => {
        signal?.removeEventListener("abort", abort)
        if (error !== null && error !== undefined) reject(error)
        else resolve(bytes.length)
      })
    })
  }

  close(): Promise<void> {
    if (this.#stdinClosed || this.#done || this.#child.stdin.destroyed) return Promise.resolve()
    this.#stdinClosed = true
    // A process can exit while stdin is being ended; a destroyed pipe need not
    // invoke its end callback. Process closure also completes the operation.
    return Promise.race([new Promise<void>((resolve) => this.#child.stdin.end(resolve)), this.#closed])
  }

  async stop(): Promise<void> {
    // Stop must not wait for stdin to drain before starting bounded termination.
    this.terminate()
    await this.#closed
  }

  terminate(): void {
    if (this.#done || this.#terminating) return
    this.#terminating = true
    this.#signal("SIGTERM")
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
