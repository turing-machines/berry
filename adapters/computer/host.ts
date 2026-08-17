import { spawn } from "node:child_process"
import type { ChildProcessByStdio } from "node:child_process"
import { chmod, mkdir, rename, unlink, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import type { Readable, Writable } from "node:stream"
import { fault, isFault } from "../../core/fault.ts"
import { CODEC } from "../../core/codec.ts"
import type { Bytes } from "../../core/codec.ts"
import type { ProcessId } from "../../core/names.ts"
import { PROGRAM_INTERPRETERS } from "../../ports/computer.ts"
import type { Computer, Process, ProcessEvent, Program, ProgramHome } from "../../ports/computer.ts"
import { utf8 } from "../../core/codec.ts"


/** §11.4: KILL follows TERM after this grace when the lifetime signal
 * ends a child that ignores the polite ask. */
const SHUTDOWN_GRACE_MS = 2000

/** §11.8: the launch argv — a `#!` or ELF program execs directly, typed
 * bytes exec through the §11.8 interpreter table; anything else never
 * spawns and the fault states the bytes' own nature and the hint. */
const launchArgv = (program: Program, path: string): readonly string[] => {
  const bytes = program.bytes
  const shebang = bytes.length >= 2 && bytes[0] === 0x23 && bytes[1] === 0x21
  const elf = bytes.length >= 4 && bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46
  if (shebang || elf) return [path]
  const interpreter = program.mediaType === undefined ? undefined : PROGRAM_INTERPRETERS[program.mediaType]
  if (interpreter !== undefined) return [...interpreter, path]
  throw fault("program_not_executable", {
    // stream: true holds back a multibyte character the byte clip cut
    // in half — a live fault clip ended in a replacement character and
    // taught mojibake instead of the program's own lead.
    observed: new TextDecoder("utf-8").decode(bytes.slice(0, 24), { stream: true }),
    hint: "a program begins with #!, is an ELF binary, or is a typed blob (a .js/.py/.sh file runs by its declared type); prose runs through sys_run, not sys_spawn",
  })
}

/** §11.5: ONE fault for a launch that fails, whichever road the error
 * takes — node throws some launch errnos synchronously (a live machine
 * caught ETXTBSY exactly there) and emits others as an `error` event;
 * both roads must meet the same named fault, never a raw exception. */
const spawnFault = (error: NodeJS.ErrnoException) =>
  fault("process_spawn_failed", {
    observed: `${error.code ?? "ERROR"}: ${String(error.message).slice(0, 200)}`,
    hint: "the program file or its #! interpreter could not be executed on this host",
  })

/** §11.3: the workspace is sealed — an empty package.json at the boundary,
 * written only when absent, so the host repository's own module
 * configuration never reaches a program: a lawful CommonJS server died
 * "require is not defined in ES module scope" on a live machine because
 * Node walked up from the workspace into this repo's `type: module`.
 * Under the seal the runtime reads the module format from the program's
 * own bytes; a manifest the workspace already holds rules unrevised. */
const seal = async (dir: string): Promise<void> => {
  try {
    await writeFile(join(dir, "package.json"), "{}\n", { flag: "wx" })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
  }
}

/**
 * The first Computer adapter (§11.3): operates the host inside a
 * configured workspace. Program bytes land content-addressed under the
 * workspace and spawn from there; files, devices and sockets stay
 * program business.
 */
export class HostComputer implements Computer {
  private readonly workspace: string
  /** §11.3: the seal covers the environment — every child receives
   * exactly the composed env, never this process's own: a live model
   * wrote the canonical `process.env.PORT || 3000`, inherited the
   * machine's own PORT=4400 and died EADDRINUSE against the machine's
   * door twice, because a fallback hint can never beat an inherited
   * override it cannot see. */
  private readonly env: NodeJS.ProcessEnv
  /** §11.3: a workspace copy lives exactly as long as a process runs it —
   * plumbing with a lifetime, so the workspace never accumulates dead
   * `.run/` droppings (and a workspace zip or git init never ships
   * them). The count covers concurrent spawns of one content-addressed
   * program: the copy dies with the LAST process. A machine killed
   * without shutdown leaves inert files a later spawn overwrites. */
  private readonly workspaceCopies = new Map<string, number>()
  /** §11.8: uniquifies the atomic materialization's temporary sibling. */
  private spawnSeq = 0

  constructor(config: Readonly<{ workspace: string; env: NodeJS.ProcessEnv }>) {
    // Resolved once, here: `spawn` resolves a relative command against
    // the child's own cwd, so a relative workspace would make the machine
    // look for the program inside itself — a live machine hit exactly
    // that as a mute ENOENT.
    this.workspace = resolve(config.workspace)
    this.env = config.env
  }

  async spawn(_id: ProcessId, program: Program, args: readonly string[], signal: AbortSignal, home: ProgramHome, env?: Readonly<{ [name: string]: string }>): Promise<Process> {
    // §11.3: EVERY copy runs from a sealed sandbox with its own neutral
    // manifest — the machine's execution semantics never depend on a
    // workspace file the model owns. The copy is extensionless, so Node
    // resolves its dialect by SCOPE: a live model ran `npm init -y`,
    // npm wrote `"type": "commonjs"` into the workspace manifest, and from
    // that moment every ESM daemon the machine spawned died SILENTLY
    // with exit 0 — the model confabulated a stdin theory and rebuilt
    // its service on escaped nohup orphans. The sandbox's `{}` manifest
    // keeps Node's syntax detection on for both dialects; the working
    // directory stays the workspace root, and package resolution still
    // walks up into the workspace's own node_modules.
    const hex = CODEC.blobId(program.bytes).slice("sha256:".length)
    const sandbox = join(this.workspace, home === "workspace" ? ".run" : ".programs")
    await mkdir(sandbox, { recursive: true })
    await seal(sandbox)
    const path = join(sandbox, hex)
    await seal(this.workspace) // §11.3: sealed before the first byte of any program ever runs
    const argv = launchArgv(program, path)
    // §11.3: retained BEFORE the write — a concurrent last-process close
    // between this write and the exec must not unlink the copy under us.
    if (home === "workspace") this.workspaceCopies.set(path, (this.workspaceCopies.get(path) ?? 0) + 1)
    let child: ChildProcessByStdio<Writable, Readable, Readable>
    try {
      // §11.8: the copy materializes ATOMICALLY — bytes land in a
      // temporary sibling and ONE rename claims the content-addressed
      // path, so no writer ever holds an exec'd path open: three
      // concurrent tool calls sharing one program raced writeFile
      // against exec on a live machine and died `spawn ETXTBSY`.
      const tmp = `${path}.tmp-${this.spawnSeq++}`
      await writeFile(tmp, program.bytes)
      await chmod(tmp, 0o755)
      await rename(tmp, path)
      // §11.3: `detached` puts the child in its OWN session — no
      // controlling terminal, so an interactive prompt fails fast and
      // honestly instead of seizing the operator's console (a live
      // `npx playwright install --with-deps` ran sudo, the password
      // prompt surfaced in the OPERATOR's terminal, and the install
      // hung forever while the line believed it was downloading); and
      // the child leads its own process group, so a stop can end the
      // WHOLE tree instead of orphaning grandchildren as escapees.
      child = spawn(argv[0] as string, [...argv.slice(1), ...args], {
        cwd: this.workspace,
        stdio: ["pipe", "pipe", "pipe"],
        // §12.8: per-process capability handover rides OVER the sealed
        // program environment — one program's provisioned addresses
        // never leak into a sibling's env.
        env: env === undefined ? this.env : { ...this.env, ...env },
        detached: true,
      })
      // §11.5: "started" is a fact, not a hope — a launch that fails is a
      // fault naming its cause, never a fabricated exit. The same live
      // machine watched seven mute `exit null/null` records teach nothing.
      await new Promise<void>((ready, failed) => {
        child.once("spawn", ready)
        child.once("error", (error: NodeJS.ErrnoException) => failed(spawnFault(error)))
      })
    } catch (error) {
      if (home === "workspace") this.releaseWorkspaceCopy(path)
      throw isFault(error) ? error : spawnFault(error as NodeJS.ErrnoException)
    }
    if (home === "workspace") child.once("close", () => this.releaseWorkspaceCopy(path))
    // §16.9: the lifetime signal ends the child — TERM, then KILL after a
    // short grace. Without a listener the shutdown abort was a signal
    // nothing heard: the child outlived its machine as an orphan and a
    // later boot marked it `lost` while it was alive.
    const onAbort = (): void => {
      signalGroup(child, "SIGTERM")
      const escalate = setTimeout(() => signalGroup(child, "SIGKILL"), SHUTDOWN_GRACE_MS)
      child.once("close", () => clearTimeout(escalate))
    }
    if (signal.aborted) onAbort()
    else {
      signal.addEventListener("abort", onAbort, { once: true })
      child.once("close", () => signal.removeEventListener("abort", onAbort))
    }
    return new HostProcess(child)
  }

  /** The copy dies with the LAST process running it; a running process
   * keeps its inode, so the unlink never races an execution. */
  private releaseWorkspaceCopy(path: string): void {
    const left = (this.workspaceCopies.get(path) ?? 1) - 1
    if (left > 0) {
      this.workspaceCopies.set(path, left)
      return
    }
    this.workspaceCopies.delete(path)
    void unlink(path).catch(() => undefined)
  }
}

/** The signal reaches the child's whole process group (it leads one —
 * spawned detached); a group already gone falls back to the direct
 * child so a stop never throws on a corpse. */
const signalGroup = (child: ChildProcessByStdio<Writable, Readable, Readable>, sig: NodeJS.Signals): void => {
  try {
    if (child.pid === undefined) throw new Error("no pid")
    process.kill(-child.pid, sig)
  } catch {
    child.kill(sig)
  }
}

class HostProcess implements Process {
  private readonly child: ChildProcessByStdio<Writable, Readable, Readable>
  private stopped = false

  constructor(child: ChildProcessByStdio<Writable, Readable, Readable>) {
    this.child = child
  }

  /** §7.10: a program that never reads its stdin fills the pipe and the
   * write callback never fires — the signal is the way out, so an
   * aborted wait can settle instead of wedging the Step forever. */
  writeStdin(bytes: Bytes, signal: AbortSignal): Promise<number> {
    return new Promise((resolve, reject) => {
      if (signal.aborted) {
        reject(new Error("stdin write aborted"))
        return
      }
      const onAbort = (): void => reject(new Error("stdin write aborted"))
      signal.addEventListener("abort", onAbort, { once: true })
      this.child.stdin.write(Buffer.from(bytes), (error) => {
        signal.removeEventListener("abort", onAbort)
        if (error) reject(error)
        else resolve(bytes.byteLength)
      })
    })
  }

  async closeStdin(): Promise<void> {
    await new Promise<void>((resolve) => this.child.stdin.end(resolve))
  }

  /** One escalating stop: TERM on the first ask, KILL on the second —
   * delivered to the child's whole PROCESS GROUP (§11.3: the child
   * leads it), or a sh-parented line would die alone and its children
   * would escape as orphans holding their ports. */
  async stop(): Promise<void> {
    signalGroup(this.child, this.stopped ? "SIGKILL" : "SIGTERM")
    this.stopped = true
  }

  /** §11.12: the group-liveness probe — signal 0 to the group the child
   * led; members alive after the shell's own death are escapees. */
  lingers(): boolean {
    try {
      if (this.child.pid === undefined) return false
      process.kill(-this.child.pid, 0)
      return true
    } catch {
      return false
    }
  }

  events(_signal: AbortSignal): AsyncIterable<ProcessEvent> {
    const child = this.child
    const queue: ProcessEvent[] = []
    let notify: (() => void) | undefined
    let done = false
    const push = (event: ProcessEvent): void => {
      queue.push(event)
      notify?.()
    }
    child.stdout.on("data", (bytes: Buffer) => push({ kind: "stdout", bytes: new Uint8Array(bytes) }))
    child.stderr.on("data", (bytes: Buffer) => push({ kind: "stderr", bytes: new Uint8Array(bytes) }))
    child.on("close", (code, signal) => {
      push({ kind: "exit", code, signal })
      done = true
      notify?.()
    })
    // After a successful start, a runtime error is evidence, never an
    // exit: the message lands as stderr bytes and `close` stays the one
    // source of the terminal truth.
    child.on("error", (error) => push({ kind: "stderr", bytes: utf8.encode(`${String(error)}\n`) }))
    return (async function* () {
      for (;;) {
        while (queue.length > 0) {
          const event = queue.shift() as ProcessEvent
          yield event
          if (event.kind === "exit") return
        }
        if (done) return
        await new Promise<void>((resolve) => {
          notify = resolve
        })
        notify = undefined
      }
    })()
  }
}
