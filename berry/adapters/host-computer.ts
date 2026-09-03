import { spawn, spawnSync } from "node:child_process"
import type { ChildProcessByStdio } from "node:child_process"
import { accessSync, chmodSync, closeSync, constants, existsSync, mkdirSync, openSync, readSync, readdirSync, readlinkSync, realpathSync, renameSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs"
import { resolve, join, relative } from "node:path"
import type { Readable, Writable } from "node:stream"
import { Address } from "../memory/address.ts"
import type { Computer as ComputerPort, ComputerEvent, ComputerLaunch, ComputerProcess, LaunchProgram } from "../world/computer.ts"

const ISOLATOR = "bwrap"
/** THE ISOLATOR'S OWN ARGUMENTS ride a pipe, never its command line: the
 * bind list spells the composition's private host paths — the record
 * root, the workspace, where the secrets file lives — and under a pid
 * namespace the isolator is PID 1, so `ps` inside would print them all
 * into the record (a live model read them off its own process list). With
 * `--args FD` the visible line is `bwrap --args 3`; the reaper stays. */
const ISOLATOR_ARGS_FD = 3
/** THE BOUND OF A SESSION, stated at its end. Under isolation every session
 * is its own pid namespace, so nothing a command starts outlives it: a
 * launcher's daemon ends with the launcher (a live model ran a start script
 * under bash, its server escaped to the host un-owned, and its key entered
 * the record). What still ran when the command returned is counted — the
 * namespace's init and this shell excluded, by shell builtins alone so no
 * fork alters the count — and said on stderr, because a silent end would
 * teach a false world. The script is a materialized program, so the
 * session's process list names it by its address rather than quoting it. */
const SESSION_EPILOGUE = '"$@"; rc=$?; set -- /proc/[0-9]*; left=$(($# - 2)); if [ "$left" -gt 0 ]; then printf "\\n[%s process(es) this command started were still running and end with it: a program that must outlive its command belongs in spawn, in its foreground form]\\n" "$left" >&2; fi; exit $rc\n'
export const SANDBOX_WORKSPACE = "/workspace"
const SANDBOX_PROGRAMS = "/.programs"
const SPECIAL_ROOTS = new Set(["/dev", "/proc", "/tmp", SANDBOX_WORKSPACE])

export type HostComputerOptions = Readonly<{
  root: string
  programs?: string
  temporary?: string
  /** The composition's own `node_modules`, lent to the programs area as
   * one symlink on its resolution walk-up: a program may buy a library
   * the composition already owns instead of hand-rolling its protocol.
   * The loan is composition authority, deliberately granted. */
  modules?: string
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
  /** the session epilogue as a materialized program, spelled inside as /.programs/<digest> */
  readonly #epilogue: string | undefined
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
    if (options.modules !== undefined && existsSync(options.modules)) this.#lendModules(resolve(options.modules))
    // THE STREAM AS WRITTEN: the machine observes a process by the lines it
    // writes, and a runtime that block-buffers stdout behind a pipe writes
    // nothing until the buffer fills or the process ends — a readiness line
    // printed without a flush once waited out a 30 s wall twice. Python is
    // the runtime with a switch for it; the composition's environment may
    // still say otherwise.
    this.#environment = { PYTHONUNBUFFERED: "1", ...options.environment }
    this.#hidden = (options.hidden ?? []).map((path) => resolve(path)).filter(existsSync)
    this.#isolated = options.isolated ?? true
    this.#grace = options.terminationGraceMs ?? 2_000
    if (!Number.isSafeInteger(this.#grace) || this.#grace <= 0) throw new Error("terminationGraceMs must be a positive integer")
    if (this.#isolated && !HostComputer.isolationAvailable()) throw new Error("Computer isolation is unavailable; install bubblewrap or explicitly compose isolated: false")
    this.#epilogue = this.#isolated ? join(SANDBOX_PROGRAMS, relative(this.#programs, this.#program(new TextEncoder().encode(SESSION_EPILOGUE)))) : undefined
  }

  /** One lent symlink: `<programs>/node_modules -> <composition modules>`.
   * A program materializes beside it, so Node's ordinary walk-up finds
   * the composition's libraries — inside the sandbox too, because the
   * host tree stands read-only there. A standing correct link is kept;
   * a real directory in its place also serves and is left alone. */
  #lendModules(modules: string): void {
    const link = join(this.#programs, "node_modules")
    try {
      if (readlinkSync(link) === modules) return
      unlinkSync(link)
    } catch {
      /* absent, or a real directory that serves on its own */
    }
    try {
      symlinkSync(modules, link)
    } catch {
      /* a concurrent composition already lent it */
    }
  }

  /** THE FACTS OF ISOLATION, for the capabilities declaration: what the
   * sandbox hides from the host and what it shares — stated by the adapter
   * that sets the flags, never hand-written beside them (a live model read
   * the shared loopback as a closed network, and the sandbox's three
   * processes as the machine's own). */
  isolation(): Readonly<Record<string, string>> | string {
    if (!this.#isolated) return "none: commands run on the host itself and see everything it runs"
    return {
      processes: "own pid namespace: the host's processes are not visible here, and nothing a session starts outlives it",
      network: "the host's own: loopback reaches ports the host listens on, and the host reaches ports bound here",
      hostname: "the host's own name, kept for programs that resolve it; it is no evidence that the host's processes are visible here",
      filesystem: `the host tree read-only; ${SANDBOX_WORKSPACE} and /tmp are the writable workspace`,
    }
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
    // THE PROGRAM IN THE LINE: every program token in a command line becomes
    // the path of its materialized bytes — the sandbox's own spelling under
    // isolation — before the shell reads the line
    const command = launch.kind === "command" ? this.#withPrograms(launch.command, launch.programs ?? []) : launch.command
    if (launch.kind === "command") this.#executable(cwd, command)
    const argv = launch.kind === "bash"
      ? ["/bin/bash", "-o", "pipefail", "-lc", command]
      : ["/bin/sh", "-lc", command]
    const isolation = this.#isolated ? this.#isolatedCommand(cwd, argv) : undefined
    const child = spawn(isolation === undefined ? argv[0] as string : ISOLATOR, isolation === undefined ? argv.slice(1) : ["--args", String(ISOLATOR_ARGS_FD), "--", ...isolation.command], {
      cwd,
      // The launch's own environment lands last: a capability the
      // machine minted for exactly this process (the pane drive wire)
      // outranks the composition's ambient values.
      env: this.#isolated
        ? { ...this.#environment, HOME: SANDBOX_WORKSPACE, ...(this.#temporary === undefined ? {} : { TMPDIR: "/tmp" }), ...launch.environment }
        : { ...this.#environment, ...launch.environment },
      detached: true,
      stdio: isolation === undefined ? ["pipe", "pipe", "pipe"] : ["pipe", "pipe", "pipe", "pipe"],
    }) as ChildProcessByStdio<Writable, Readable, Readable>
    if (isolation !== undefined) {
      // the isolator reads its options to EOF: NUL-separated, then closed
      const feed = child.stdio[ISOLATOR_ARGS_FD] as Writable
      feed.on("error", () => undefined)
      feed.end(Buffer.concat(isolation.options.map((word) => Buffer.from(`${word}\0`))))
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

  /** The sandbox's own spellings of host locations under the root: what
   * pwd prints for the root, and what /tmp binds. One table, read by every
   * door — this cwd and the file doors alike — so a location a program made
   * under one spelling is reachable under every other. Empty outside
   * isolation, where the host's names are the only names. */
  spellings(): Readonly<Record<string, string>> {
    if (!this.#isolated) return {}
    return { [SANDBOX_WORKSPACE]: this.#root, ...(this.#temporary === undefined ? {} : { "/tmp": this.#temporary }) }
  }

  /** The door reads every spelling it teaches: inside isolation pwd
   * prints /workspace, so an absolute path under the sandbox name is the
   * same location under the root (a live model wrote back the cwd its
   * own bash had printed and was refused). */
  #cwd(value?: string): string {
    const spoken = value ?? "."
    const taught = Object.entries(this.spellings()).sort(([left], [right]) => right.length - left.length)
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

  /** THE EXEC LAW, asked before the launch: a command whose first word
   * names a workspace file the kernel would refuse to execute — no execute
   * bit, exit 126 a moment later — is refused here, naming the interpreter
   * road: a script is not a command, its interpreter is (the shebang says
   * which), and args follow the command, never lead it. A word that is not
   * a path (a PATH lookup, a shell form) is the shell's to read. */
  #executable(cwd: string, command: string): void {
    const word = command.trim().split(/\s+/)[0] ?? ""
    if (word === "" || /["'`$\\]/.test(word)) return
    const taught = Object.entries(this.spellings()).sort(([left], [right]) => right.length - left.length)
      .find(([name]) => word === name || word.startsWith(`${name}/`))
    const named = taught === undefined ? word : `${taught[1]}${word.slice(taught[0].length)}`
    if (!named.startsWith("/") && !named.startsWith("./") && !named.startsWith("../")) return
    const path = resolve(cwd, named)
    if (!this.#inside(path)) return
    try {
      if (!statSync(path).isFile()) return
      accessSync(path, constants.X_OK)
      return
    } catch (error) {
      if (!(error instanceof Error) || (error as NodeJS.ErrnoException).code !== "EACCES") return
    }
    const interpreter = this.#shebang(path)
    const road = interpreter === undefined ? "name its interpreter before the path" : `command "${interpreter} ${word}"`
    throw new Error(`command names a file the kernel will not execute (no execute bit; exit 126 awaits): ${word} — a script runs under its interpreter: ${road}; args follow the command and never lead it`)
  }

  /** The interpreter a script's own first line names, as one word: the
   * program after `#!`, the word after `/usr/bin/env` when that is it. */
  #shebang(path: string): string | undefined {
    const head = Buffer.alloc(256)
    let read = 0
    let handle: number | undefined
    try {
      handle = openSync(path, "r")
      read = readSync(handle, head, 0, head.length, 0)
    } catch {
      return undefined
    } finally {
      if (handle !== undefined) closeSync(handle)
    }
    const line = head.subarray(0, read).toString("utf8").split("\n")[0] ?? ""
    if (!line.startsWith("#!")) return undefined
    const words = line.slice(2).trim().split(/\s+/).filter((held) => held !== "")
    const program = words[0]?.endsWith("/env") === true ? words.slice(1).find((held) => !held.startsWith("-")) : words[0]
    return program === undefined || program === "" ? undefined : program
  }

  #inside(path: string): boolean {
    return path === this.#root || path.startsWith(`${this.#root}/`)
  }

  #withPrograms(line: string, programs: readonly LaunchProgram[]): string {
    let spelled = line
    for (const program of programs) {
      const host = this.#program(program.bytes)
      const path = this.#isolated ? join(SANDBOX_PROGRAMS, relative(this.#programs, host)) : host
      spelled = spelled.split(program.token).join(path)
    }
    return spelled
  }

  #program(bytes: Uint8Array): string {
    const path = join(this.#programs, Address.derive("blob", bytes).digest)
    const temporary = `${path}.tmp-${this.#materialization++}`
    writeFileSync(temporary, bytes, { flag: "wx" })
    chmodSync(temporary, 0o755)
    renameSync(temporary, path)
    return path
  }

  /** The isolator's options — mounts and namespace, the part that spells
   * host paths — fed over the arguments pipe, and the command it runs —
   * the epilogue program and the launch — on its own command line, since
   * the isolator takes no command from the pipe. */
  #isolatedCommand(cwd: string, argv: readonly string[]): Readonly<{ options: readonly string[]; command: readonly string[] }> {
    const hiddenDirectories = this.#hidden.filter((path) => statSync(path).isDirectory())
    const roots = readdirSync("/").map((name) => resolve("/", name)).filter((path) => !SPECIAL_ROOTS.has(path))
    const projectedCwd = join(SANDBOX_WORKSPACE, relative(this.#root, cwd))
    if (this.#epilogue === undefined) throw new Error("the session epilogue is not materialized")
    const options = [
      "--tmpfs", "/",
      ...roots.flatMap((path) => ["--ro-bind", path, path]),
      "--dev", "/dev",
      "--proc", "/proc",
      ...this.#hidden.flatMap((path) => hiddenDirectories.includes(path) ? ["--tmpfs", path] : ["--ro-bind", "/dev/null", path]),
      "--bind", this.#root, SANDBOX_WORKSPACE,
      ...(this.#temporary === undefined ? ["--dir", "/tmp"] : ["--bind", this.#temporary, "/tmp"]),
      "--ro-bind", this.#programs, SANDBOX_PROGRAMS,
      ...hiddenDirectories.flatMap((path) => ["--remount-ro", path]),
      "--remount-ro", "/",
      "--chdir", projectedCwd,
      "--unshare-pid",
      "--die-with-parent",
    ]
    return { options, command: ["/bin/sh", this.#epilogue, ...argv] }
  }
}

class HostProcess implements ComputerProcess {
  readonly #child: ChildProcessByStdio<Writable, Readable, Readable>
  readonly #queue: ComputerEvent[] = []
  readonly #stdinFailures = new Set<(error: Error) => void>()
  #notify: (() => void) | undefined
  #done = false
  #stopped = false
  #stdinFailure: Error | undefined
  readonly #grace: number

  constructor(child: ChildProcessByStdio<Writable, Readable, Readable>, grace: number) {
    this.#child = child
    this.#grace = grace
    child.stdout.on("data", (bytes: Buffer) => this.#push({ kind: "stdout", bytes: new Uint8Array(bytes) }))
    child.stderr.on("data", (bytes: Buffer) => this.#push({ kind: "stderr", bytes: new Uint8Array(bytes) }))
    child.on("error", (error) => this.#push({ kind: "stderr", bytes: new TextEncoder().encode(`${String(error)}\n`) }))
    child.stdin.on("error", (error) => this.#failStdin(error))
    child.once("close", (code, signal) => {
      this.#failStdin(new Error("process stdin is closed"))
      this.#push({ kind: "exit", code, signal })
      this.#done = true
      this.#notify?.()
    })
  }

  write(bytes: Uint8Array, signal?: AbortSignal): Promise<number> {
    if (bytes.length === 0) return Promise.resolve(0)
    if (this.#stdinFailure !== undefined) return Promise.reject(this.#stdinFailure)
    if (this.#done || this.#child.stdin.destroyed || this.#child.stdin.writableEnded || !this.#child.stdin.writable) {
      return Promise.reject(new Error("process stdin is closed"))
    }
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
        this.#stdinFailures.delete(fail)
        if (error !== undefined && error !== null) reject(error)
        else resolve(bytes.length)
      }
      const abort = (): void => finish(new DOMException("stdin write aborted", "AbortError"))
      const fail = (error: Error): void => finish(error)
      signal?.addEventListener("abort", abort, { once: true })
      this.#stdinFailures.add(fail)
      if (this.#stdinFailure !== undefined) {
        finish(this.#stdinFailure)
        return
      }
      try {
        this.#child.stdin.write(Buffer.from(bytes), finish)
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  close(): Promise<void> {
    if (this.#child.stdin.destroyed || this.#child.stdin.writableEnded) return Promise.resolve()
    return new Promise((resolve, reject) => {
      let settled = false
      const finish = (error?: Error | null): void => {
        if (settled) return
        settled = true
        this.#stdinFailures.delete(fail)
        if (error !== undefined && error !== null) reject(error)
        else resolve()
      }
      const fail = (error: Error): void => finish(error)
      this.#stdinFailures.add(fail)
      if (this.#stdinFailure !== undefined) {
        finish(this.#stdinFailure)
        return
      }
      try {
        this.#child.stdin.end(finish)
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)))
      }
    })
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

  #failStdin(error: Error): void {
    this.#stdinFailure ??= error
    for (const fail of [...this.#stdinFailures]) fail(this.#stdinFailure)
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
