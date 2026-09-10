import { encodeUtf8 } from "../utils/utf8.ts"
import { spawn, spawnSync, type ChildProcessByStdio } from "node:child_process"
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs"
import { open, type FileHandle } from "node:fs/promises"
import { setPriority, tmpdir } from "node:os"
import { join, relative, resolve } from "node:path"
import type { Writable } from "node:stream"
import type { Computer, ComputerEvent, ComputerLaunch, ComputerProcess, ProcessStatus } from "../world/computer.ts"

const ISOLATOR = "bwrap"
const ISOLATOR_ARGS_FD = 3
const SANDBOX_WORKSPACE = "/workspace"
const SPECIAL_ROOTS = new Set(["/dev", "/proc", "/tmp", SANDBOX_WORKSPACE])
const EPILOGUE = '"$@"; rc=$?; set -- /proc/[0-9]*; left=$(($# - 2)); if [ "$left" -gt 0 ]; then printf "\\n[%s process(es) this command started were still running and end with it]\\n" "$left" >&2; fi; exit $rc\n'
/** The output files are read this often while the process lives, and once more after it exits. */
const POLL_MS = 50
/** The computer's processes yield to the machine: a launched process and everything it forks run at this niceness, so
 * the record and the window are served at the machine's own speed whatever the workload it started. */
const WORKLOAD_NICENESS = 10
const LEFT_NAMED = 10

/** One line of /proc/<pid>/stat: the command between the parentheses and the fields after them, so that field n of
 * the kernel's numbering is fields[n - 4]. */
type ProcStat = Readonly<{ pid: number; command: string; fields: readonly string[] }>

/** The processes alive in a process group as /proc shows them; empty where /proc is not readable. */
/** The processes of a line: those in its process group and those descended from its shell by parent, since a
 * program that starts its own group (apt runs dpkg so) is the line's work all the same (caffe-cifar-10 2026-09-09:
 * "nothing written to files; the youngest process, tail" during a 300 MB install). */
/** Every process /proc shows at this instant, with its parent and group; empty where /proc is not readable. */
const processTable = (): (ProcStat & { ppid: number; pgid: number })[] => {
  const all: (ProcStat & { ppid: number; pgid: number })[] = []
  let names: string[]
  try { names = readdirSync("/proc") } catch { return [] }
  for (const name of names) {
    const pid = Number(name)
    if (!Number.isInteger(pid)) continue
    try {
      const stat = readFileSync(`/proc/${name}/stat`, "utf8")
      const close = stat.lastIndexOf(")")
      const fields = stat.slice(close + 2).split(" ")
      all.push({ pid, command: stat.slice(stat.indexOf("(") + 1, close), fields, ppid: Number(fields[1]), pgid: Number(fields[2]) })
    } catch { /* gone between the listing and the read */ }
  }
  return all
}

/** The processes born while a line ran and alive after it, outside its group and outside every group that stood
 * before the line: a daemon that made its own session (qemu -daemonize, setsid) is the line's work all the same,
 * and the receipt names it (install-windows-3.11 2026-09-10: a daemonized guest invisible to the ledger, polled by
 * hand for 2697 s of sleeps; feal 2026-09-10: nohup children found by scanning /proc). */
const strays = (before: ReadonlyMap<number, number>, group: number, mark: string): readonly string[] => {
  const groups = new Set(before.values())
  const owned = new Set(groupProcesses(group).map(({ pid }) => pid))
  // The line's own mark decides: every process born of the line carries BERRY_REQUEST in its environment, and a
  // process another line or session started at the same time does not (the survey never guesses by time alone).
  const marked = (pid: number): boolean => { try { return readFileSync(`/proc/${pid}/environ`).includes(`BERRY_REQUEST=${mark}\0`) } catch { return false } }
  return processTable().filter(({ pid, pgid }) => !before.has(pid) && pid !== group && !owned.has(pid) && !groups.has(pgid) && marked(pid)).map(({ pid, command }) => `${pid} ${command}`)
}

const groupProcesses = (group: number): ProcStat[] => {
  const all = processTable()
  const mine = new Set<number>([group])
  let grew = true
  while (grew) {
    grew = false
    for (const stat of all) if (!mine.has(stat.pid) && (stat.pgid === group || mine.has(stat.ppid))) { mine.add(stat.pid); grew = true }
  }
  return all.filter((stat) => mine.has(stat.pid)).map(({ pid, command, fields }) => ({ pid, command, fields }))
}

/** The processes still alive in a process group, "pid command" each. */
const survivors = (group: number, except: number): readonly string[] => groupProcesses(group).filter(({ pid }) => pid !== except).map(({ pid, command }) => `${pid} ${command}`)

/** The clock ticks /proc/<pid>/stat counts CPU time in: USER_HZ, 100 on every Linux the kernel's interface is defined for. */
const USER_HZ = 100
/** The status of a process group at this instant: its CPU time summed over the live processes (their own and their
 * reaped children's), and the youngest process by start time, with its state, the kernel function it waits in and
 * its stdin as the kernel names them; absent when nothing of the group is alive or /proc is not readable. */
const statusOf = (group: number): ProcessStatus | undefined => {
  const processes = groupProcesses(group)
  if (processes.length === 0) return undefined
  const ticks = (stat: ProcStat, ...indices: number[]): number => indices.reduce((sum, index) => sum + Number(stat.fields[index]), 0)
  const cpuMs = Math.round(processes.reduce((sum, stat) => sum + ticks(stat, 11, 12, 13, 14), 0) * (1000 / USER_HZ))
  // The bytes the group wrote to storage, as /proc/<pid>/io counts them: a silent process that writes is not idle.
  const writtenBytes = processes.reduce((sum, stat) => {
    try { return sum + Number(/^write_bytes: (\d+)/m.exec(readFileSync(`/proc/${stat.pid}/io`, "utf8"))?.[1] ?? 0) } catch { return sum }
  }, 0)
  // Start times are USER_HZ ticks: a shell and the child it forks share one tick, so ties go by pid.
  const younger = (a: ProcStat, b: ProcStat): boolean => Number(a.fields[19]) > Number(b.fields[19]) || (Number(a.fields[19]) === Number(b.fields[19]) && a.pid > b.pid)
  const youngest = processes.reduce((oldest, stat) => younger(stat, oldest) ? stat : oldest)
  const wchan = ((): string | undefined => { try { return readFileSync(`/proc/${youngest.pid}/wchan`, "utf8").trim() } catch { return undefined } })()
  // What its stdin is, in words: an inode number was read as a pid and killed (circuit-fibsqrt 2026-09-09).
  const stdin = ((): string | undefined => {
    let link: string
    try { link = readlinkSync(`/proc/${youngest.pid}/fd/0`) } catch { return undefined }
    return link.startsWith("socket:") ? "a socket" : link.startsWith("pipe:") ? "a pipe" : /^\/dev\/(pts\/|tty)/.test(link) ? "a terminal" : link
  })()
  return { cpuMs, writtenBytes, youngest: { command: youngest.command, state: youngest.fields[0] ?? "?", ...(wchan === undefined || wchan === "" || wchan === "0" ? {} : { wchan }), ...(stdin === undefined ? {} : { stdin }) } }
}
/** The shell's own command line: the option and the line come from the environment, by name. A non-zero exit names
 * the last command the line ran, on stderr as the line's own words, so a stage that stopped an && list is a fact and
 * not a reading of the code (compile-compcert 2026-09-10: `ls ccomp* clightgen* && make install` returned 2 from ls,
 * make install never ran, the model verified the compiler three times and returned with 900 s to spare). */
const LINE_SHELL = 'trap \'BERRY_LAST=$BASH_COMMAND\' DEBUG; set -o "$BERRY_SHELLOPT"; eval "$BERRY_LINE"; rc=$?; if [ "$rc" -ne 0 ]; then printf "\\n[exit %s: the last command the line ran was: %s]\\n" "$rc" "$BERRY_LAST" >&2; fi; exit "$rc"'
const READ_CHUNK = 256 * 1024

export type HostComputerOptions = Readonly<{
  root: string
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
  readonly #root: string
  readonly #temporary: string | undefined
  readonly #environment: Readonly<Record<string, string | undefined>>
  readonly #hidden: readonly string[]
  readonly #isolated: boolean
  readonly #grace: number
  readonly #journal: string | undefined
  readonly #journalBytes: number

  constructor(options: HostComputerOptions) {
    this.#journalBytes = options.journalBytes ?? 64 * 1024 * 1024
    if (!Number.isSafeInteger(this.#journalBytes) || this.#journalBytes <= 0) throw new Error("journalBytes must be a positive integer")
    if (options.journal !== undefined) {
      mkdirSync(resolve(options.journal), { recursive: true })
      this.#journal = realpathSync(resolve(options.journal))
    }
    const root = resolve(options.root)
    mkdirSync(root, { recursive: true })
    this.#root = realpathSync(root)
    if (options.temporary !== undefined) {
      const temporary = resolve(options.temporary)
      mkdirSync(temporary, { recursive: true })
      this.#temporary = realpathSync(temporary)
      if (!this.#inside(this.#temporary)) throw new Error("Computer temporary directory escapes the workspace")
    }
    // Every program on a line writes to a file, never a terminal: Python's stdio is unbuffered so its words reach the
    // journal as they are said, and Debian's package tools never wait on a prompt a closed stdin cannot answer.
    this.#environment = { PYTHONUNBUFFERED: "1", DEBIAN_FRONTEND: "noninteractive", ...options.environment }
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
    // The line is not in the shell's command line: it rides the environment and the shell evaluates it, so a pattern
    // that names the line's own words (pkill -f, pgrep -f) finds the programs the line runs and never the shell that
    // runs the line (caffe-cifar-10 2026-09-09: pkill -f pip ended its own shell sixteen times and a while pgrep loop
    // counted itself for 300 s); pipefail rides the same way, so the option's name is not in the command line either.
    const argv = ["/bin/bash", "-lc", LINE_SHELL]
    const line = { BERRY_REQUEST: launch.request, BERRY_LINE: launch.command, BERRY_SHELLOPT: "pipefail" }
    const isolated = this.#isolated ? this.#isolate(cwd, argv) : undefined
    const output = this.#journal === undefined ? mkdtempSync(join(tmpdir(), "berry-process-")) : join(this.#journal, launch.request)
    if (this.#journal !== undefined) { rmSync(output, { recursive: true, force: true }); mkdirSync(output, { recursive: true }) }
    const sinks = [openSync(join(output, JOURNAL.out), "w"), openSync(join(output, JOURNAL.err), "w")]
    // The processes standing before the line, by group: what is born during it and outlives it is the line's.
    const before = new Map(processTable().map(({ pid, pgid }) => [pid, pgid] as const))
    let child: ChildProcessByStdio<Writable, null, null>
    try {
      child = spawn(isolated === undefined ? argv[0] as string : ISOLATOR, isolated === undefined ? argv.slice(1) : ["--args", String(ISOLATOR_ARGS_FD), "--", ...isolated.command], {
        cwd,
        env: this.#isolated
          ? { ...this.#environment, HOME: SANDBOX_WORKSPACE, ...(this.#temporary === undefined ? {} : { TMPDIR: "/tmp" }), ...launch.environment, ...line }
          : { ...this.#environment, ...launch.environment, ...line },
        detached: true,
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
    const process = new HostProcess(child, output, this.#grace, lifetime, isolated === undefined ? cwd : join(SANDBOX_WORKSPACE, relative(this.#root, cwd)), isolated === undefined, this.#journal !== undefined, this.#journalBytes, before, launch.request)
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
    return names.filter((name) => { const pid = readPid(join(this.#journal!, name)); return pid !== undefined && !existsSync(join(this.#journal!, name, JOURNAL.exit)) && alive(pid) })
  }

  /** The attachment survives through the journal: a reader over a standing journal, from its first byte, that ends
   * when the process does; its stdin is not held (the pipe belonged to the machine that launched it), stop signals
   * the process's group, release lets it be. */
  async attach(identity: string, lifetime: AbortSignal): Promise<ComputerProcess | undefined> {
    if (this.#journal === undefined) return undefined
    const directory = join(this.#journal, identity)
    const pid = readPid(directory)
    if (pid === undefined || !existsSync(join(directory, JOURNAL.out))) return undefined
    // A journal whose process is gone is still read: its output, and an exit the machine that held it never saw.
    return new AttachedProcess(directory, pid, this.#grace, lifetime, this.#journalBytes)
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

type Stream = { readonly kind: "stdout" | "stderr"; readonly handle: FileHandle; offset: number }

class HostProcess implements ComputerProcess {
  readonly cwd: string
  readonly journal: string | undefined
  readonly #child: ChildProcessByStdio<Writable, null, null>
  readonly #output: string
  readonly #bound: number
  #overflow: number | undefined
  /** Whether the process group outlives the line: in a sandbox the namespace ends with it and the epilogue counts. */
  readonly #groupOutlives: boolean
  readonly #streams: Stream[] = []
  readonly #queue: ComputerEvent[] = []
  readonly #closed: Promise<void>
  readonly #grace: number
  readonly #lifetime: AbortSignal
  readonly #abort = (): void => this.terminate()
  /** Resolves once the child runs; rejects when it never started, and the process then ends as exited. */
  readonly spawned: Promise<void>
  #notify: (() => void) | undefined
  #wake: (() => void) | undefined
  #exit: Extract<ComputerEvent, { kind: "exit" }> | undefined
  #done = false
  #released = false
  #terminating = false
  /** Resolves once termination's grace has run and the group was killed; absent while the process lives untouched. */
  #ended: Promise<void> | undefined
  #stdinClosed = false

  constructor(child: ChildProcessByStdio<Writable, null, null>, output: string, grace: number, lifetime: AbortSignal, cwd: string, groupOutlives: boolean, journaled: boolean, bound: number, before: ReadonlyMap<number, number>, mark: string) {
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
      this.#push({ kind: "stderr", bytes: encodeUtf8(`${String(error)}\n`) })
      if (child.pid === undefined && this.#exit === undefined) {
        this.#exit = { kind: "exit", code: null, signal: null }
        this.#wake?.()
      }
    })
    child.once("exit", (code, signal) => {
      // The wall ends the group: under termination the exit is delivered once the grace has run and the group was
      // killed, so the survivors named are the ones that escaped the group, not the ones about to die.
      const settle = (): void => {
        const left = this.#groupOutlives && child.pid !== undefined ? [...survivors(child.pid, child.pid), ...strays(before, child.pid, mark)] : []
        this.#exit = { kind: "exit", code, signal, ...(left.length === 0 ? {} : { left: left.slice(0, LEFT_NAMED) }), ...(this.#overflow === undefined ? {} : { overflow: this.#overflow }) }
        if (this.journal !== undefined) try { writeFileSync(join(this.journal, JOURNAL.exit), `${code ?? ""} ${signal ?? ""}\n`) } catch { /* the journal's directory is gone */ }
        this.#wake?.()
      }
      if (this.#ended === undefined) settle()
      else void this.#ended.then(settle)
    })
    if (lifetime.aborted) this.terminate()
    else lifetime.addEventListener("abort", this.#abort, { once: true })
    this.#closed = this.#drive()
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
    if (this.#done) return Promise.reject(new Error("the process has exited; nothing can be written to it"))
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
    if (this.#stdinClosed || this.#done || this.#child.stdin.destroyed) return Promise.resolve()
    this.#stdinClosed = true
    // A process can exit while stdin is being ended; a destroyed pipe need not
    // invoke its end callback. Process closure also completes the operation.
    return Promise.race([new Promise<void>((resolve) => this.#child.stdin.end(resolve)), this.#closed])
  }

  /** The group's status as /proc shows it: the child leads its own group, so the group is its pid. */
  status(): ProcessStatus | undefined {
    return this.#done || this.#child.pid === undefined ? undefined : statusOf(this.#child.pid)
  }

  async stop(): Promise<void> {
    // Stop must not wait for stdin to drain before starting bounded termination.
    this.terminate()
    await this.#closed
  }

  /** The machine lets go: its input closes, no further output is read, and the process stays as the computer keeps it. */
  release(): void {
    if (this.#done || this.#released) return
    this.#released = true
    this.#stdinClosed = true
    this.#child.stdin.destroy()
    this.#child.unref()
    this.#wake?.()
  }

  terminate(): void {
    if (this.#done || this.#released || this.#terminating) return
    this.#terminating = true
    this.#signal("SIGTERM")
    // The wall ends the group: past the grace, whatever the line's group still holds is killed, whether or not the
    // shell itself has already exited; a child that ignores SIGTERM (apt-get, a daemon) does not outlive the wall
    // holding its locks against the next line.
    this.#ended = new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        const pid = this.#child.pid
        if (!this.#done || (this.#groupOutlives && pid !== undefined && survivors(pid, pid).length > 0)) this.#signal("SIGKILL")
        resolve()
      }, this.#grace)
      timer.unref()
    })
  }

  /** Reads the output files while the process lives and once more after it exits; a release ends the reading. */
  async #drive(): Promise<void> {
    try {
      for (const [kind, name] of [["stdout", "out"], ["stderr", "err"]] as const) this.#streams.push({ kind, handle: await open(join(this.#output, name), "r"), offset: 0 })
      while (!this.#released) {
        await this.#drain()
        if (this.#exit !== undefined) {
          await this.#drain()
          this.#push(this.#exit)
          return
        }
        await this.#pause()
      }
    } finally {
      this.#done = true
      this.#lifetime.removeEventListener("abort", this.#abort)
      await Promise.all(this.#streams.map((stream) => stream.handle.close().catch(() => undefined)))
      // The journal is kept: a temporary output ends with the attachment; a journal stays on the computer.
      if (!this.#released && this.journal === undefined) rmSync(this.#output, { recursive: true, force: true })
      this.#notify?.()
    }
  }

  async #drain(): Promise<void> {
    // The bound of a journal: a process that says more than the journal holds is stopped, since nothing can read
    // what nobody keeps; the exit says at which byte.
    if (this.#overflow === undefined && !this.#terminating) {
      let total = 0
      for (const stream of this.#streams) total += (await stream.handle.stat()).size
      if (total > this.#bound) { this.#overflow = total; this.terminate() }
    }
    for (const stream of this.#streams) {
      for (;;) {
        const size = (await stream.handle.stat()).size
        if (size <= stream.offset || this.#released) break
        const length = Math.min(size - stream.offset, READ_CHUNK)
        const buffer = new Uint8Array(length)
        const { bytesRead } = await stream.handle.read(buffer, 0, length, stream.offset)
        if (bytesRead === 0) break
        stream.offset += bytesRead
        this.#push({ kind: stream.kind, bytes: bytesRead === length ? buffer : buffer.subarray(0, bytesRead) })
      }
    }
  }

  /** Waits one poll interval, or less when the process exits or is released. */
  #pause(): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => { this.#wake = undefined; resolve() }, POLL_MS)
      this.#wake = (): void => { clearTimeout(timer); this.#wake = undefined; resolve() }
    })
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

/** A reader over a journal whose process another machine launched: output from the journal's first byte, the exit
 * when the process ends (its pid gone, or the exit file written), stop by signalling the group, no stdin. */
class AttachedProcess implements ComputerProcess {
  readonly cwd = "."
  readonly journal: string
  readonly attached = true as const
  readonly #pid: number
  readonly #grace: number
  readonly #bound: number
  readonly #queue: ComputerEvent[] = []
  readonly #streams: Stream[] = []
  #notify: (() => void) | undefined
  #wake: (() => void) | undefined
  #done = false
  #released = false
  #terminating = false
  readonly #closed: Promise<void>

  constructor(journal: string, pid: number, grace: number, lifetime: AbortSignal, bound: number) {
    this.journal = journal
    this.#pid = pid
    this.#grace = grace
    this.#bound = bound
    if (lifetime.aborted) this.terminate()
    else lifetime.addEventListener("abort", () => this.terminate(), { once: true })
    this.#closed = this.#drive()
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

  write(): Promise<number> {
    return Promise.reject(new Error("this process was attached through its journal after the machine that launched it let go; its stdin is not held: read it, stop it, or spawn it again"))
  }

  close(): Promise<void> {
    return Promise.resolve()
  }

  status(): ProcessStatus | undefined {
    return this.#done ? undefined : statusOf(this.#pid)
  }

  async stop(): Promise<void> {
    this.terminate()
    await this.#closed
  }

  release(): void {
    if (this.#done || this.#released) return
    this.#released = true
    this.#wake?.()
  }

  terminate(): void {
    if (this.#done || this.#released || this.#terminating) return
    this.#terminating = true
    try { process.kill(-this.#pid, "SIGTERM") } catch { try { process.kill(this.#pid, "SIGTERM") } catch { /* gone */ } }
    const timer = setTimeout(() => { if (alive(this.#pid)) try { process.kill(-this.#pid, "SIGKILL") } catch { try { process.kill(this.#pid, "SIGKILL") } catch { /* gone */ } } }, this.#grace)
    timer.unref()
  }

  async #drive(): Promise<void> {
    try {
      for (const [kind, name] of [["stdout", JOURNAL.out], ["stderr", JOURNAL.err]] as const) this.#streams.push({ kind, handle: await open(join(this.journal, name), "r"), offset: 0 })
      while (!this.#released) {
        await this.#drain()
        const ended = existsSync(join(this.journal, JOURNAL.exit)) || !alive(this.#pid)
        if (ended) {
          await this.#drain()
          const recorded = (() => { try { return readFileSync(join(this.journal, JOURNAL.exit), "utf8").trim().split(" ") } catch { return undefined } })()
          const code = recorded?.[0] !== undefined && recorded[0] !== "" ? Number(recorded[0]) : null
          this.#queue.push({ kind: "exit", code: Number.isInteger(code) ? code : null, signal: recorded?.[1] !== undefined && recorded[1] !== "" ? recorded[1] : null, ...(recorded === undefined ? { unknown: true } : {}) })
          this.#notify?.()
          return
        }
        await new Promise<void>((resolve) => { const timer = setTimeout(() => { this.#wake = undefined; resolve() }, POLL_MS); this.#wake = (): void => { clearTimeout(timer); this.#wake = undefined; resolve() } })
      }
    } finally {
      this.#done = true
      await Promise.all(this.#streams.map((stream) => stream.handle.close().catch(() => undefined)))
      this.#notify?.()
    }
  }

  async #drain(): Promise<void> {
    let total = 0
    for (const stream of this.#streams) {
      for (;;) {
        const size = (await stream.handle.stat()).size
        if (size <= stream.offset || this.#released) break
        const length = Math.min(size - stream.offset, READ_CHUNK)
        const buffer = new Uint8Array(length)
        const { bytesRead } = await stream.handle.read(buffer, 0, length, stream.offset)
        if (bytesRead === 0) break
        stream.offset += bytesRead
        this.#queue.push({ kind: stream.kind, bytes: bytesRead === length ? buffer : buffer.subarray(0, bytesRead) })
        this.#notify?.()
      }
      total += stream.offset
    }
    if (total > this.#bound && !this.#terminating) this.terminate()
  }
}
