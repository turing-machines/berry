import { encodeUtf8 } from "../../utils/utf8.ts"
import { createHash } from "node:crypto"
import { eraseDirectory } from "../storage/erase-directory.ts"
import { spawn, spawnSync, type ChildProcessByStdio } from "node:child_process"
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs"
import { open, type FileHandle } from "node:fs/promises"
import { setPriority, tmpdir } from "node:os"
import { join, relative, resolve, sep } from "node:path"
import type { Writable } from "node:stream"
import type { Computer, ComputerEvent, ComputerLaunch, ComputerProcess, ProcessStatus } from "../../world/computer.ts"

import { hostPlatform, surveyWords, type HostPlatform } from "./host-platform.ts"

const ISOLATOR = "bwrap"
const ISOLATOR_ARGS_FD = 3
const SANDBOX_WORKSPACE = "/workspace"
const SPECIAL_ROOTS = new Set(["/dev", "/proc", "/tmp", SANDBOX_WORKSPACE])
/** A survivor named as a shell may be the line's own fork before its exec; its name is read again after this long. */
const SURVIVOR_NAME_MS = 40
const SHELL_NAMED = /^\d+ (?:bash|sh|dash|zsh|ksh)$/
const EPILOGUE = '"$@"; rc=$?; set -- /proc/[0-9]*; left=$(($# - 2)); if [ "$left" -gt 0 ]; then printf "\\n[%s process(es) this command started were still running and end with it]\\n" "$left" >&2; fi; exit $rc\n'
/** The output files are read this often while the process lives, and once more after it exits. */
const POLL_MS = 50
/** The computer's processes yield to the machine: a launched process and everything it forks run at this niceness, so
 * the record and the window are served at the machine's own speed whatever the workload it started. */
const WORKLOAD_NICENESS = 10
const LEFT_NAMED = 10
const KILL_SETTLE_MS = 1000

const READ_CHUNK = 256 * 1024
/** The survey's wall: past it the words say what arrived and that the rest was not surveyed. */
export const SURVEY_MS = 10_000

export type HostComputerOptions = Readonly<{
  root: string
  platform?: HostPlatform
  temporary?: string
  environment: Readonly<Record<string, string | undefined>>
  hidden?: readonly string[]
  isolated?: boolean
  terminationGraceMs?: number
  /** The process journal: the directory under which every process's output rests, `<journal>/<request>/{out, err,
   * pid, exit}`, kept after the process ends; absent, a temporary directory that ends with the attachment. */
  journal?: string
  /** The bytes a process may write to its journal (out and err together) before it is stopped; default 64 MiB. */
  journalBytes?: number
}>

/** What a journal directory holds. */
const JOURNAL = { out: "out", err: "err", pid: "pid", exit: "exit", launch: "launch" } as const
// A request is an identity, never a path. Windows additionally forbids colon.
const journalName = (identity: string): string => {
  if (!identity || identity === "." || identity === "..") throw new Error("invalid process identity")
  const encoded = encodeURIComponent(identity)
  return process.platform === "win32" ? encoded : encoded.replace(/%3A/g, ":")
}
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch { return false } }
const readPid = (directory: string): number | undefined => {
  try { const pid = Number(readFileSync(join(directory, JOURNAL.pid), "utf8").trim()); return Number.isInteger(pid) && pid > 0 ? pid : undefined } catch { return undefined }
}

/** A host adapter for the graph-blind Computer port.
 *
 * the process is the computer's: a launched process writes its output to files on the computer, not to pipes the
 * machine holds, so the machine reads what it said and can let it go at any moment at no cost to it; a background
 * child a shell line leaves behind does not hold the line. The isolated computer is a sandbox that ends with the
 * machine, by its own declaration. */
export class HostComputer implements Computer {
  readonly #identity: string
  readonly #root: string
  readonly #platform: HostPlatform
  /** The shell's words and what this computer hosts, surveyed once, the first time a tool is described. */
  get description(): string {
    const facts = this.facts
    return facts === undefined ? this.#platform.description : `${this.#platform.description} ${facts}`
  }
  /** The survey's words once made; null until the first description. */
  #facts: string | undefined | null = null
  readonly #temporary: string | undefined
  readonly #environment: Readonly<Record<string, string | undefined>>
  readonly #hidden: readonly string[]
  readonly #isolated: boolean
  readonly #grace: number
  readonly #journal: string | undefined
  readonly #journalBytes: number

  constructor(options: HostComputerOptions) {
    this.#platform = options.platform ?? hostPlatform(process.platform, options.environment)
    this.#journalBytes = options.journalBytes ?? 64 * 1024 * 1024
    if (!Number.isSafeInteger(this.#journalBytes) || this.#journalBytes <= 0) throw new Error("journalBytes must be a positive integer")
    if (options.journal !== undefined) {
      mkdirSync(resolve(options.journal), { recursive: true })
      this.#journal = realpathSync(resolve(options.journal))
    }
    const root = resolve(options.root)
    mkdirSync(root, { recursive: true })
    this.#root = realpathSync(root)
    this.#identity = createHash("sha256").update(`${this.#root}\0${this.#journal ?? ""}`).digest("hex")
    if (options.temporary !== undefined) {
      const temporary = resolve(options.temporary)
      mkdirSync(temporary, { recursive: true })
      this.#temporary = realpathSync(temporary)
      if (!this.#inside(this.#temporary)) throw new Error("Computer temporary directory escapes the workspace")
    }
    // Every program on a line writes to a file, never a terminal: Python's stdio is unbuffered so its words reach the
    // journal as they are said, and Debian's package tools never wait on a prompt a closed stdin cannot answer.
    this.#environment = { PYTHONUNBUFFERED: "1", PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8", DEBIAN_FRONTEND: "noninteractive", ...options.environment }
    const hidden = [...new Set((options.hidden ?? []).map((path) => resolve(path)).filter(existsSync))]
    // A path beneath a hidden directory is hidden with it: the outer tmpfs covers it, and a mount there fails once the
    // outer one stands (WebArena, 2026-09-15: the machine's own record beneath a hidden attempt directory broke every line).
    this.#hidden = hidden.filter((path) => !hidden.some((other) => path.startsWith(`${other}${sep}`)))
    this.#isolated = options.isolated ?? true
    this.#grace = options.terminationGraceMs ?? 2_000
    if (!Number.isSafeInteger(this.#grace) || this.#grace <= 0) throw new Error("terminationGraceMs must be a positive integer")
    if (this.#isolated && !HostComputer.isolationAvailable()) throw new Error("Computer isolation is unavailable; install bubblewrap or explicitly compose isolated: false")
  }

  /** What this computer hosts, in words, surveyed from the computer itself as a line runs: its user, environment and
   * sandbox; undefined where the platform writes no survey. Surveyed once, lazily, since the description is read when
   * the tools are made and a bridge makes this computer anew for every request it serves. */
  get facts(): string | undefined {
    if (this.#facts === null) this.#facts = this.#survey()
    return this.#facts
  }

  #survey(): string | undefined {
    const line = this.#platform.survey
    if (line === undefined) return undefined
    const shell = this.#platform.shell(line)
    const argv = shell.argv
    const isolated = this.#isolated ? this.#isolate(this.#root, argv) : undefined
    const env = this.#isolated
      ? { ...this.#environment, HOME: SANDBOX_WORKSPACE, ...(this.#temporary === undefined ? {} : { TMPDIR: "/tmp" }), ...shell.environment }
      : { ...this.#environment, ...shell.environment }
    // The sandbox takes its options on stdin, the one pipe a synchronous run offers; the survey reads nothing there.
    const result = isolated === undefined
      ? spawnSync(argv[0] as string, argv.slice(1), { cwd: this.#root, env, encoding: "utf8", timeout: SURVEY_MS, maxBuffer: 1024 * 1024, windowsHide: true })
      : spawnSync(ISOLATOR, ["--args", "0", "--", ...isolated.command], { cwd: this.#root, env, input: Buffer.concat(isolated.options.map(word => Buffer.from(`${word}\0`))), encoding: "utf8", timeout: SURVEY_MS, maxBuffer: 1024 * 1024 })
    const stopped = result.error === undefined ? undefined : (result.error as NodeJS.ErrnoException).code === "ETIMEDOUT" ? `its ${SURVEY_MS / 1000} s bound` : result.error.message
    return surveyWords(result.stdout ?? "", stopped)
  }

  static isolationAvailable(): boolean {
    if (process.platform !== "linux") return false
    try {
      return spawnSync(ISOLATOR, ["--ro-bind", "/", "/", "--", "/bin/true"], { stdio: "ignore", timeout: 5_000 }).status === 0
    } catch {
      return false
    }
  }

  async reset(): Promise<void> {
    // Completed shells can leave children behind. Reverify their inherited
    // request mark: an old journal PID may now belong to an unrelated process.
    if (this.#journal !== undefined) {
      const marks = new Set<string>()
      for (const name of readdirSync(this.#journal)) {
        let mark
        try { mark = decodeURIComponent(name) } catch { continue }
        if (/^[0-9a-f]{64}:\d+$/.test(mark)) marks.add(mark)
      }
      const deadline = performance.now() + 5_000
      for (;;) {
        const owned = marks.size ? this.#platform.owned?.(this.#identity, marks) ?? [] : []
        if (!owned.length) break
        if (performance.now() >= deadline) throw new Error("machine processes have not stopped")
        for (const pid of owned) {
          try { process.kill(pid, "SIGKILL") } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error }
        }
        await new Promise(resolve => setTimeout(resolve, 25))
      }
      await eraseDirectory(this.#journal)
    }
    await eraseDirectory(this.#root)
    if (this.#temporary !== undefined) mkdirSync(this.#temporary, { recursive: true })
  }

  async spawn(launch: ComputerLaunch, lifetime: AbortSignal): Promise<ComputerProcess> {
    lifetime.throwIfAborted()
    const cwd = this.#cwd(launch.cwd)
    // The line is not in the shell's command line: it rides the environment and the shell evaluates it, so a pattern
    // that names the line's own words (pkill -f, pgrep -f) finds the programs the line runs and never the shell that
    // runs the line (caffe-cifar-10 2026-09-09: pkill -f pip ended its own shell sixteen times and a while pgrep loop
    // counted itself for 300 s); pipefail rides the same way, so the option's name is not in the command line either.
    const shell = this.#platform.shell(launch.command)
    const argv = shell.argv
    const line = { ...shell.environment, BERRY_REQUEST: launch.request, BERRY_COMPUTER: this.#identity }
    const isolated = this.#isolated ? this.#isolate(cwd, argv) : undefined
    const output = this.#journal === undefined ? mkdtempSync(join(tmpdir(), "berry-process-")) : join(this.#journal, journalName(launch.request))
    if (this.#journal !== undefined) { rmSync(output, { recursive: true, force: true }); mkdirSync(output, { recursive: true }) }
    const sinks = [openSync(join(output, JOURNAL.out), "w"), openSync(join(output, JOURNAL.err), "w")]
    // The processes standing before the line, by group: what is born during it and outlives it is the line's.
    const before = this.#platform.snapshot()
    let child: ChildProcessByStdio<Writable, null, null>
    try {
      child = spawn(isolated === undefined ? argv[0] as string : ISOLATOR, isolated === undefined ? argv.slice(1) : ["--args", String(ISOLATOR_ARGS_FD), "--", ...isolated.command], {
        cwd,
        env: this.#isolated
          ? { ...this.#environment, HOME: SANDBOX_WORKSPACE, ...(this.#temporary === undefined ? {} : { TMPDIR: "/tmp" }), ...launch.environment, ...line }
          : { ...this.#environment, ...launch.environment, ...line },
        detached: this.#platform.detached,
        windowsHide: true,
        stdio: isolated === undefined ? ["pipe", sinks[0]!, sinks[1]!] : ["pipe", sinks[0]!, sinks[1]!, "pipe"],
      }) as ChildProcessByStdio<Writable, null, null>
    } catch (error) {
      rmSync(output, { recursive: true, force: true })
      throw error
    } finally {
      for (const sink of sinks) closeSync(sink)
    }
    if (child.pid !== undefined) try { setPriority(child.pid, WORKLOAD_NICENESS) } catch { /* the computer keeps its own scheduling */ }
    if (this.#journal !== undefined && child.pid !== undefined) {
      // The recorded launch: the journal spells what was launched, so a later reader knows what it reads and what
      // to launch again; the environment's values stay out (a secret is not a fact of the launch).
      writeFileSync(join(output, JOURNAL.pid), `${child.pid}\n`)
      writeFileSync(join(output, JOURNAL.launch), `${JSON.stringify({ command: launch.command, cwd: launch.cwd ?? ".", environment: Object.keys(launch.environment ?? {}) })}\n`)
    }
    // The listener stands before the first yield: the process owns its child from the instant of the spawn, so an
    // exit that arrives while anything else is awaited, the output files opening among it, is never lost.
    const process = new HostProcess(child, output, this.#grace, lifetime, isolated === undefined ? cwd : join(SANDBOX_WORKSPACE, relative(this.#root, cwd)), isolated === undefined, this.#journal !== undefined, this.#journalBytes, before, launch.request, this.#platform)
    if (isolated !== undefined) {
      const options = child.stdio[ISOLATOR_ARGS_FD] as Writable
      options.on("error", () => undefined)
      options.end(Buffer.concat(isolated.options.map((word) => Buffer.from(`${word}\0`))))
    }
    await process.spawned
    return process
  }

  /** The identities whose journals hold a process still alive: what a machine born now can attach to. */
  attached(): readonly string[] {
    if (this.#journal === undefined) return []
    let names: string[]
    try { names = readdirSync(this.#journal) } catch { return [] }
    return names.filter((name) => { const pid = readPid(join(this.#journal!, name)); return pid !== undefined && !existsSync(join(this.#journal!, name, JOURNAL.exit)) && alive(pid) }).map(name => decodeURIComponent(name))
  }

  /** The attachment survives through the journal: a reader over a standing journal, from its first byte, that ends
   * when the process does; its stdin is not held (the pipe belonged to the machine that launched it), stop signals
   * the process's group, release lets it be. */
  async attach(identity: string, lifetime: AbortSignal): Promise<ComputerProcess | undefined> {
    if (this.#journal === undefined) return undefined
    const directory = join(this.#journal, journalName(identity))
    const pid = readPid(directory)
    if (pid === undefined || !existsSync(join(directory, JOURNAL.out))) return undefined
    // A journal whose process is gone is still read: its output, and an exit the machine that held it never saw.
    return new AttachedProcess(directory, pid, this.#grace, lifetime, this.#journalBytes, this.#platform)
  }

  /** Without isolation the host is the sandbox: any existing directory may be the working directory, as in the shell. */
  #cwd(value?: string): string {
    const spoken = value ?? "."
    // The refusal names the PATH: the spoken cwd and the workspace root as the shell spells it, so the retry is a
    // path named from that root.
    const root = this.#isolated ? SANDBOX_WORKSPACE : this.#root
    const absent = (): Error => new Error(`cwd does not exist: ${spoken}; paths are named from the workspace root ${root}`)
    const escapes = (): Error => new Error(`cwd escapes the workspace: ${spoken}; paths are named from the workspace root ${root}`)
    if (!this.#isolated) {
      try { return realpathSync(resolve(this.#root, spoken)) } catch { throw absent() }
    }
    const taught = Object.entries(this.#spellings()).sort(([left], [right]) => right.length - left.length)
      .find(([name]) => spoken === name || spoken.startsWith(`${name}/`))
    const named = taught === undefined ? spoken : `${taught[1]}${spoken.slice(taught[0].length)}`
    const requested = resolve(this.#root, named)
    if (!this.#inside(requested)) throw escapes()
    let cwd: string
    try {
      cwd = realpathSync(requested)
    } catch {
      throw absent()
    }
    if (!this.#inside(cwd)) throw escapes()
    return cwd
  }

  #inside(path: string): boolean {
    return path === this.#root || path.startsWith(`${this.#root}${sep}`)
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
      // A later /tmp binding can cover hidden state mounted beneath it.
      ...hiddenDirectories.flatMap((path) => ["--remount-ro", path]),
      "--bind", this.#root, SANDBOX_WORKSPACE,
      ...(this.#temporary === undefined ? ["--dir", "/tmp"] : ["--bind", this.#temporary, "/tmp"]),
      "--remount-ro", "/",
      "--chdir", join(SANDBOX_WORKSPACE, relative(this.#root, cwd)),
      "--unshare-pid",
      "--die-with-parent",
    ]
    return { options, command: ["/bin/sh", "-c", EPILOGUE, "berry-command", ...argv] }
  }
}

type Stream = { readonly kind: "stdout" | "stderr"; readonly handle: FileHandle; offset: number }

/** One journal reader owns file cursors and event delivery for both new and revived processes. */
class ProcessOutput {
  readonly #streams: Stream[] = []
  readonly #queue: ComputerEvent[] = []
  #notify: (() => void) | undefined
  #done = false
  get done(): boolean { return this.#done }
  get delivered(): number { return this.#streams.reduce((sum, stream) => sum + stream.offset, 0) }
  async open(directory: string): Promise<void> {
    for (const [kind, name] of [["stdout", JOURNAL.out], ["stderr", JOURNAL.err]] as const) this.#streams.push({ kind, handle: await open(join(directory, name), "r"), offset: 0 })
  }
  async size(): Promise<number> {
    let total = 0
    for (const stream of this.#streams) total += (await stream.handle.stat()).size
    return total
  }
  async drain(released: () => boolean): Promise<void> {
    for (const stream of this.#streams) {
      for (;;) {
        const size = (await stream.handle.stat()).size
        if (size <= stream.offset || released()) break
        const length = Math.min(size - stream.offset, READ_CHUNK)
        const buffer = new Uint8Array(length)
        const { bytesRead } = await stream.handle.read(buffer, 0, length, stream.offset)
        if (bytesRead === 0) break
        stream.offset += bytesRead
        this.push({ kind: stream.kind, bytes: bytesRead === length ? buffer : buffer.subarray(0, bytesRead) })
      }
    }
  }
  push(event: ComputerEvent): void { this.#queue.push(event); this.#notify?.() }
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
  async close(): Promise<void> {
    this.#done = true
    await Promise.all(this.#streams.map((stream) => stream.handle.close().catch(() => undefined)))
    this.#notify?.()
  }
}

class HostProcess implements ComputerProcess {
  readonly cwd: string
  readonly journal: string | undefined
  readonly #child: ChildProcessByStdio<Writable, null, null>
  readonly #platform: HostPlatform
  readonly #output: string
  readonly #bound: number
  #overflow: number | undefined
  /** Whether the process group outlives the line: in a sandbox the namespace ends with it and the epilogue counts. */
  readonly #groupOutlives: boolean
  readonly #closed: Promise<void>
  readonly #grace: number
  readonly #lifetime: AbortSignal
  readonly #abort = (): void => this.terminate()
  /** Resolves once the child runs; rejects when it never started, and the process then ends as exited. */
  readonly spawned: Promise<void>
  #wake: (() => void) | undefined
  #exit: Extract<ComputerEvent, { kind: "exit" }> | undefined
  readonly #reader = new ProcessOutput()
  #released = false
  #terminating = false
  /** Resolves once termination's grace has run and the group was killed; absent while the process lives untouched. */
  #ended: Promise<void> | undefined
  #stdinClosed = false

  constructor(child: ChildProcessByStdio<Writable, null, null>, output: string, grace: number, lifetime: AbortSignal, cwd: string, groupOutlives: boolean, journaled: boolean, bound: number, before: ReadonlyMap<number, number>, mark: string, platform: HostPlatform) {
    this.#platform = platform
    this.cwd = cwd
    this.journal = journaled ? output : undefined
    this.#bound = bound
    this.#groupOutlives = groupOutlives
    this.#child = child
    this.#output = output
    this.#grace = grace
    this.#lifetime = lifetime
    child.stdin.on("error", () => undefined)
    this.spawned = new Promise<void>((ready, reject) => {
      child.once("spawn", ready)
      child.once("error", reject)
    })
    child.on("error", (error) => {
      this.#reader.push({ kind: "stderr", bytes: encodeUtf8(`${String(error)}\n`) })
      if (child.pid === undefined && this.#exit === undefined) {
        this.#exit = { kind: "exit", code: null, signal: null }
        this.#wake?.()
      }
    })
    child.once("exit", (code, signal) => {
      // The wall ends the group: under termination the exit is delivered once the grace has run and the group was
      // killed, so the survivors named are the ones that escaped the group, not the ones about to die.
      const survivors = (): readonly string[] => this.#groupOutlives && child.pid !== undefined ? this.#platform.left(before, child.pid, mark) : []
      const settle = (left: readonly string[]): void => {
        this.#exit = { kind: "exit", code, signal, ...(left.length === 0 ? {} : { left: left.slice(0, LEFT_NAMED) }), ...(this.#overflow === undefined ? {} : { overflow: this.#overflow }) }
        if (this.journal !== undefined) try { writeFileSync(join(this.journal, JOURNAL.exit), `${code ?? ""} ${signal ?? ""}\n`) } catch { /* the journal's directory is gone */ }
        this.#wake?.()
      }
      // A survivor still named as the shell at the shell's exit is its fork on the way into its own program ("sleep 2 &"
      // read as "bash" on a loaded runner, 2026-09-16): its name is read once more a moment later, so the receipt names
      // the program the line left, not the instant of its birth.
      const name = (): void => {
        const left = survivors()
        if (left.some(entry => SHELL_NAMED.test(entry))) setTimeout(() => settle(survivors()), SURVIVOR_NAME_MS)
        else settle(left)
      }
      if (this.#ended === undefined) name()
      else void this.#ended.then(name)
    })
    if (lifetime.aborted) this.terminate()
    else lifetime.addEventListener("abort", this.#abort, { once: true })
    this.#closed = this.#drive()
  }

  events(): AsyncIterable<ComputerEvent> { return this.#reader.events() }

  write(bytes: Uint8Array, signal?: AbortSignal): Promise<number> {
    if (this.#reader.done) return Promise.reject(new Error("the process has exited; nothing can be written to it"))
    if (this.#stdinClosed) return Promise.reject(new Error("stdin of this process was closed by an earlier end; stop ends the process, or spawn it again"))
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
    if (this.#stdinClosed || this.#reader.done || this.#child.stdin.destroyed) return Promise.resolve()
    this.#stdinClosed = true
    // A process can exit while stdin is being ended; a destroyed pipe need not
    // invoke its end callback. Process closure also completes the operation.
    return Promise.race([new Promise<void>((resolve) => this.#child.stdin.end(resolve)), this.#closed])
  }

  /** The group's status as /proc shows it: the child leads its own group, so the group is its pid. */
  status(): ProcessStatus | undefined {
    return this.#reader.done || this.#child.pid === undefined ? undefined : this.#platform.status(this.#child.pid)
  }

  async stop(): Promise<void> {
    // Stop must not wait for stdin to drain before starting bounded termination.
    this.terminate()
    await this.#closed
  }

  /** The machine lets go: its input closes, no further output is read, and the process stays as the computer keeps it. */
  release(): void {
    if (this.#reader.done || this.#released) return
    this.#released = true
    this.#stdinClosed = true
    this.#child.stdin.destroy()
    this.#child.unref()
    this.#wake?.()
  }

  terminate(): void {
    if (this.#reader.done || this.#released || this.#terminating) return
    this.#terminating = true
    this.#signal("SIGTERM")
    // The wall ends the group: past the grace, whatever the line's group still holds is killed, whether or not the
    // shell itself has already exited; a child that ignores SIGTERM (apt-get, a daemon) does not outlive the wall
    // holding its locks against the next line.
    this.#ended = new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        const pid = this.#child.pid
        if (!this.#reader.done || (this.#groupOutlives && pid !== undefined && this.#platform.survivors(pid, pid).length > 0)) this.#signal("SIGKILL")
        // Signal delivery is asynchronous. Observe live descendants settling before
        // publishing the exit; a bounded deadline still reports genuinely stuck work.
        const deadline = performance.now() + KILL_SETTLE_MS
        const settled = (): void => {
          if (!this.#groupOutlives || pid === undefined || this.#platform.survivors(pid, pid).length === 0 || performance.now() >= deadline) { resolve(); return }
          setTimeout(settled, POLL_MS).unref()
        }
        settled()
      }, this.#grace)
      timer.unref()
    })
  }

  /** Reads the output files while the process lives and once more after it exits; a release ends the reading. */
  async #drive(): Promise<void> {
    try {
      await this.#reader.open(this.#output)
      while (!this.#released) {
        await this.#drain()
        if (this.#exit !== undefined) {
          await this.#drain()
          this.#reader.push(this.#exit)
          return
        }
        await this.#pause()
      }
    } finally {
      this.#lifetime.removeEventListener("abort", this.#abort)
      await this.#reader.close()
      // The journal is kept: a temporary output ends with the attachment; a journal stays on the computer.
      if (!this.#released && this.journal === undefined) rmSync(this.#output, { recursive: true, force: true })
    }
  }

  async #drain(): Promise<void> {
    // The bound of a journal: a process that says more than the journal holds is stopped, since nothing can read
    // what nobody keeps; the exit says at which byte.
    if (this.#overflow === undefined && !this.#terminating) {
      const total = await this.#reader.size()
      if (total > this.#bound) { this.#overflow = total; this.terminate() }
    }
    await this.#reader.drain(() => this.#released)
  }

  /** Waits one poll interval, or less when the process exits or is released. */
  #pause(): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => { this.#wake = undefined; resolve() }, POLL_MS)
      this.#wake = (): void => { clearTimeout(timer); this.#wake = undefined; resolve() }
    })
  }

  #signal(signal: NodeJS.Signals): void {
    try {
      if (this.#child.pid === undefined) throw new Error("child has no process id")
      this.#platform.signal(this.#child.pid, signal)
    } catch {
      this.#child.kill(signal)
    }
  }
}

/** A reader over a journal whose process another machine launched: output from the journal's first byte, the exit
 * when the process ends (its pid gone, or the exit file written), stop by signalling the group, no stdin. */
class AttachedProcess implements ComputerProcess {
  readonly cwd = "."
  readonly journal: string
  readonly attached = true as const
  readonly #pid: number
  readonly #platform: HostPlatform
  readonly #grace: number
  readonly #bound: number
  #wake: (() => void) | undefined
  readonly #reader = new ProcessOutput()
  #released = false
  #terminating = false
  readonly #closed: Promise<void>

  constructor(journal: string, pid: number, grace: number, lifetime: AbortSignal, bound: number, platform: HostPlatform) {
    this.#platform = platform
    this.journal = journal
    this.#pid = pid
    this.#grace = grace
    this.#bound = bound
    if (lifetime.aborted) this.terminate()
    else lifetime.addEventListener("abort", () => this.terminate(), { once: true })
    this.#closed = this.#drive()
  }

  events(): AsyncIterable<ComputerEvent> { return this.#reader.events() }

  write(): Promise<number> {
    return Promise.reject(new Error("this process was attached through its journal after the machine that launched it let go; its stdin is not held: read it, stop it, or spawn it again"))
  }

  close(): Promise<void> {
    return Promise.resolve()
  }

  status(): ProcessStatus | undefined {
    return this.#reader.done ? undefined : this.#platform.status(this.#pid)
  }

  async stop(): Promise<void> {
    this.terminate()
    await this.#closed
  }

  release(): void {
    if (this.#reader.done || this.#released) return
    this.#released = true
    this.#wake?.()
  }

  terminate(): void {
    if (this.#reader.done || this.#released || this.#terminating) return
    this.#terminating = true
    this.#platform.signal(this.#pid, "SIGTERM")
    const timer = setTimeout(() => { if (alive(this.#pid)) this.#platform.signal(this.#pid, "SIGKILL") }, this.#grace)
    timer.unref()
  }

  async #drive(): Promise<void> {
    try {
      await this.#reader.open(this.journal)
      while (!this.#released) {
        await this.#drain()
        const ended = existsSync(join(this.journal, JOURNAL.exit)) || !alive(this.#pid)
        if (ended) {
          await this.#drain()
          const recorded = (() => { try { return readFileSync(join(this.journal, JOURNAL.exit), "utf8").trim().split(" ") } catch { return undefined } })()
          const code = recorded?.[0] !== undefined && recorded[0] !== "" ? Number(recorded[0]) : null
          this.#reader.push({ kind: "exit", code: Number.isInteger(code) ? code : null, signal: recorded?.[1] !== undefined && recorded[1] !== "" ? recorded[1] : null, ...(recorded === undefined ? { unknown: true } : {}) })
          return
        }
        await new Promise<void>((resolve) => { const timer = setTimeout(() => { this.#wake = undefined; resolve() }, POLL_MS); this.#wake = (): void => { clearTimeout(timer); this.#wake = undefined; resolve() } })
      }
    } finally {
      await this.#reader.close()
    }
  }

  async #drain(): Promise<void> {
    await this.#reader.drain(() => this.#released)
    if (this.#reader.delivered > this.#bound && !this.#terminating) this.terminate()
  }
}
