import { spawn, spawnSync } from "node:child_process"
import type { ChildProcessByStdio } from "node:child_process"
import { chmodSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import type { Readable, Writable } from "node:stream"
import { digestOf, addressOf } from "../tape/hash.ts"
import { plainSegment } from "../tape/block.ts"
import type { Computer, Launch, Process, ProcessEvent } from "../world/computer.ts"

/**
 * The host adapter: the world/computer port driven by this host's
 * child_process. Every guard below is atomic safety bought by a named
 * incident on a live predecessor tape — none is a feature for later.
 */

type Child = ChildProcessByStdio<Writable, Readable, Readable>

/** KILL follows TERM after this grace when the lifetime signal ends a
 * child that ignores the polite ask. */
const DEFAULT_GRACE_MS = 2000

/** The manifest guard: an empty package.json at the boundary, written only
 * when absent, BEFORE the first byte of any program runs. A lawful
 * CommonJS server died "require is not defined in ES module scope" when
 * Node walked up into the machine repo's `type: module`; later a model
 * ran `npm init -y`, npm wrote `"type": "commonjs"` into the workspace
 * manifest, and every ESM daemon died SILENTLY with exit 0 — the model
 * confabulated a stdin theory and rebuilt on escaped nohup orphans. The
 * `{}` guard keeps the dialect read from the program's own bytes. */
const neutralManifest = (dir: string): void => {
  try {
    writeFileSync(join(dir, "package.json"), "{}\n", { flag: "wx" })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
  }
}

/**
 * THE FILESYSTEM SANDBOX — the legacy's sixth guard ("the workspace beside
 * the tape, never inside it"), made a wall instead of a distance: a
 * program's ONE window on the machine is the workspace — the partition it
 * stands in — and the machine's own directory (the tape, the blob store, the
 * private key, the roster) does not exist from inside it. Bought live: a
 * model's program ran `ls ../..`, found the blob store's keys and copied a
 * payload out of it — and `peer.key`, the private half that signs for
 * this machine, stood one `cat` away; `peers.json`, the operator's trust,
 * one append away. The sandbox is a mount namespace (bubblewrap): the host
 * filesystem as it is — the programs' tools, caches and /tmp keep
 * working — the machine directory replaced by an empty tmpfs, the
 * partition bound back into place; the child keeps its cwd and its own
 * process group (the stop still ends the whole tree), and dies with the
 * machine. What the sandbox does not do: hide OTHER machines of the same
 * user on one host (a test setup; in the world one device is one
 * machine), or cut the network (a program's tools need it).
 */
export type Sandbox = Readonly<{ hide: string; show: readonly string[] }>

const BWRAP = "bwrap"

/** The sandboxed command line, stated once: bubblewrap around the program. */
export const sandboxedArgv = (sandbox: Sandbox, cwd: string, line: readonly string[]): readonly string[] => [
  BWRAP,
  "--dev-bind", "/", "/", // the host as it is, devices included: /dev/null is a program's right

  "--tmpfs", sandbox.hide,
  ...sandbox.show.flatMap((dir) => ["--bind", dir, dir]),
  "--chdir", cwd,
  "--die-with-parent",
  "--",
  ...line,
]

/** Whether this host can lay the sandbox: bubblewrap present and able to
 * bind the root — a host without it runs programs unsandboxed, and the
 * composition says so loudly. */
export const sandboxAvailable = (): boolean => {
  try {
    return spawnSync(BWRAP, ["--dev-bind", "/", "/", "--", "sh", "-c", "echo x > /dev/null"], { stdio: "ignore", timeout: 5000 }).status === 0
  } catch {
    return false
  }
}

/** The one shaping of a launch errno, whichever road it took. */
const shaped = (error: NodeJS.ErrnoException): Error =>
  new Error(`${error.code ?? "ERROR"}: ${String(error.message).slice(0, 200)}`)

/** The signal reaches the child's whole PROCESS GROUP (it leads one —
 * spawned detached); a group already gone falls back to the direct child
 * so a stop never throws on a corpse. */
const signalGroup = (child: Child, sig: NodeJS.Signals): void => {
  try {
    if (child.pid === undefined) throw new Error("no pid")
    process.kill(-child.pid, sig)
  } catch {
    child.kill(sig)
  }
}

export class HostComputer implements Computer {
  /** Resolved absolute ONCE, here: `spawn` resolves a relative command
   * against the child's own cwd, so a relative workspace made a live
   * machine look for the program inside itself — a mute ENOENT. The
   * workspace stands BESIDE the tape, never inside it. */
  private readonly workspace: string
  /** The environment scrub: every child receives exactly the composed
   * environment, never this process's own (composed via scrubbedEnv). */
  private readonly env: Readonly<{ [name: string]: string }>
  private readonly graceMs: number
  /** The filesystem sandbox, when the host can lay it. */
  private readonly sandbox: Sandbox | undefined
  /** A copy lives exactly as long as a process runs it — plumbing with a
   * lifetime, so the workspace never accumulates dead `.run/` droppings.
   * The count covers concurrent spawns of one content-addressed program:
   * the copy dies with the LAST process. */
  private readonly copies = new Map<string, number>()
  /** Uniquifies the atomic materialization's temporary sibling. */
  private spawnSeq = 0

  constructor(config: Readonly<{ workspace: string; env: Readonly<{ [name: string]: string }>; graceMs?: number; sandbox?: Sandbox }>) {
    this.workspace = resolve(config.workspace)
    this.env = config.env
    this.graceMs = config.graceMs ?? DEFAULT_GRACE_MS
    this.sandbox = config.sandbox
  }

  async spawn(launch: Launch, args: readonly string[], signal: AbortSignal): Promise<Process> {
    const runDir = join(this.workspace, ".run")
    mkdirSync(runDir, { recursive: true })
    // both guards laid before the first byte of any program runs
    neutralManifest(this.workspace)
    neutralManifest(runDir)
    // the copy's path IS its content address — the digest the tape law
    // already assigns; identical programs collapse onto one inode
    const hex = digestOf(addressOf(launch.bytes))
    const path = join(runDir, hex)
    const argv = launch.interpreter.length === 0 ? [path] : [...launch.interpreter, path]
    // retained BEFORE the write — a concurrent last-process close between
    // this write and the exec must not unlink the copy under us
    this.copies.set(path, (this.copies.get(path) ?? 0) + 1)
    let child: Child
    try {
      // the copy materializes ATOMICALLY: bytes commit in a temporary
      // sibling and ONE rename claims the content-addressed path, so no
      // writer ever holds an exec'd path open — three concurrent calls
      // sharing one program raced writeFile against exec on a live
      // machine and died `spawn ETXTBSY`
      const tmp = `${path}.tmp-${this.spawnSeq++}`
      writeFileSync(tmp, launch.bytes)
      chmodSync(tmp, 0o755)
      renameSync(tmp, path)
      // `detached` puts the child in its OWN session — no controlling
      // terminal, so an interactive prompt fails fast instead of seizing
      // the operator's console (a live `npx playwright install` ran sudo
      // and its password prompt surfaced in the OPERATOR's terminal); and
      // the child leads its own process group, so the stop ends the WHOLE
      // tree instead of orphaning grandchildren as escapees
      // the filesystem sandbox wraps the whole line: the program, its args
      const line = [...argv, ...args]
      const exec = this.sandbox === undefined ? line : sandboxedArgv(this.sandbox, this.workspace, line)
      child = spawn(exec[0] as string, exec.slice(1), {
        cwd: this.workspace,
        stdio: ["pipe", "pipe", "pipe"],
        env: this.env,
        detached: true,
      }) as Child
      // "started" is a fact, not a hope: node throws some launch errnos
      // synchronously and emits others as an `error` event — both roads
      // meet ONE rejection here, never a fabricated exit (a live machine
      // watched seven mute `exit null/null` records state nothing)
      await new Promise<void>((ready, failed) => {
        child.once("spawn", ready)
        child.once("error", (error: NodeJS.ErrnoException) => failed(shaped(error)))
      })
    } catch (error) {
      this.release(path)
      throw error instanceof Error && (error as NodeJS.ErrnoException).code === undefined ? error : shaped(error as NodeJS.ErrnoException)
    }
    child.once("close", () => this.release(path))
    // the lifetime signal ends the child — TERM, then KILL after the
    // grace. Without a listener the abort was a signal nothing heard: a
    // child outlived its machine as an orphan on a live predecessor
    const onAbort = (): void => {
      signalGroup(child, "SIGTERM")
      const escalate = setTimeout(() => signalGroup(child, "SIGKILL"), this.graceMs)
      child.once("close", () => clearTimeout(escalate))
    }
    if (signal.aborted) onAbort()
    else {
      signal.addEventListener("abort", onAbort, { once: true })
      child.once("close", () => signal.removeEventListener("abort", onAbort))
    }
    return new HostProcess(child)
  }

  /** The channel's input side: bytes commit at a relative path INSIDE
   * the workspace — every segment is guarded plain, so no name can
   * walk a record out of the workspace; a parent folder is born with its
   * first file. */
  writeFile(name: string, bytes: Uint8Array): void {
    if (!name.split("/").every(plainSegment)) {
      throw new Error(`writeFile: ${JSON.stringify(name)} does not stay inside the workspace — a payload is written IN the workspace, never beside it`)
    }
    const path = join(this.workspace, name)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, bytes)
  }

  /** The copy dies with the LAST process running it; a running process
   * keeps its inode, so the unlink never races an execution. */
  private release(path: string): void {
    const left = (this.copies.get(path) ?? 1) - 1
    if (left > 0) {
      this.copies.set(path, left)
      return
    }
    this.copies.delete(path)
    try {
      unlinkSync(path)
    } catch {
      /* already gone */
    }
  }
}

const utf8 = new TextEncoder()

class HostProcess implements Process {
  private readonly child: Child

  constructor(child: Child) {
    this.child = child
    // a child that exits before reading its pipe raises EPIPE on stdin as
    // an `error` event; unheard it would crash the composition — the
    // write callback still reports the truth to the writer
    child.stdin.on("error", () => undefined)
  }

  writeStdin(bytes: Uint8Array, signal: AbortSignal): Promise<void> {
    return new Promise((done, failed) => {
      if (signal.aborted) {
        failed(new Error("stdin write aborted"))
        return
      }
      const onAbort = (): void => failed(new Error("stdin write aborted"))
      signal.addEventListener("abort", onAbort, { once: true })
      this.child.stdin.write(Buffer.from(bytes), (error) => {
        signal.removeEventListener("abort", onAbort)
        if (error) failed(error)
        else done()
      })
    })
  }

  async closeStdin(): Promise<void> {
    await new Promise<void>((done) => this.child.stdin.end(done))
  }

  /** The group-liveness probe — signal 0 to the group the child led;
   * members alive after the child's own death are escapees. */
  orphans(): boolean {
    try {
      if (this.child.pid === undefined) return false
      process.kill(-this.child.pid, 0)
      return true
    } catch {
      return false
    }
  }

  events(): AsyncIterable<ProcessEvent> {
    const child = this.child
    const queue: ProcessEvent[] = []
    let notify: (() => void) | undefined
    const push = (event: ProcessEvent): void => {
      queue.push(event)
      notify?.()
    }
    child.stdout.on("data", (bytes: Buffer) => push({ kind: "stdout", bytes: new Uint8Array(bytes) }))
    child.stderr.on("data", (bytes: Buffer) => push({ kind: "stderr", bytes: new Uint8Array(bytes) }))
    // `close` is the ONE source of terminal truth: after a successful
    // start a runtime error is evidence (stderr bytes), never an exit
    child.on("close", (code, signal) => push({ kind: "exit", code, signal }))
    child.on("error", (error) => push({ kind: "stderr", bytes: utf8.encode(`${String(error)}\n`) }))
    return (async function* () {
      for (;;) {
        while (queue.length > 0) {
          const event = queue.shift() as ProcessEvent
          yield event
          if (event.kind === "exit") return
        }
        await new Promise<void>((wake) => {
          notify = wake
        })
        notify = undefined
      }
    })()
  }
}
