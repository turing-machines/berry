import { spawn } from "node:child_process"
import type { ChildProcessByStdio } from "node:child_process"
import { chmodSync, linkSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import type { Readable, Writable } from "node:stream"
import { mintHash } from "../tape/hash.ts"
import type { Computer, Launch, Process, ProcessEvent } from "../world/computer.ts"

/**
 * The host adapter: the world/computer port driven by this host's
 * child_process. Every seal below is atomic safety bought by a named
 * incident on a live predecessor tape — none is a feature for later.
 */

type Child = ChildProcessByStdio<Writable, Readable, Readable>

/** KILL follows TERM after this grace when the lifetime signal ends a
 * child that ignores the polite ask. */
const DEFAULT_GRACE_MS = 2000

/** The manifest seal: an empty package.json at the boundary, written only
 * when absent, BEFORE the first byte of any program runs. A lawful
 * CommonJS server died "require is not defined in ES module scope" when
 * Node walked up into the machine repo's `type: module`; later a model
 * ran `npm init -y`, npm wrote `"type": "commonjs"` into the workspace
 * manifest, and every ESM daemon died SILENTLY with exit 0 — the model
 * confabulated a stdin theory and rebuilt on escaped nohup orphans. The
 * `{}` seal keeps the dialect read from the program's own bytes. */
const seal = (dir: string): void => {
  try {
    writeFileSync(join(dir, "package.json"), "{}\n", { flag: "wx" })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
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
  /** The environment seal: every child receives exactly the composed
   * environment, never this process's own (composed via sealedEnv). */
  private readonly env: Readonly<{ [name: string]: string }>
  private readonly graceMs: number
  /** A copy lives exactly as long as a process runs it — plumbing with a
   * lifetime, so the workspace never accumulates dead `.run/` droppings.
   * The count covers concurrent spawns of one content-addressed program:
   * the copy dies with the LAST process. */
  private readonly copies = new Map<string, number>()
  /** Uniquifies the atomic materialization's temporary sibling. */
  private spawnSeq = 0

  constructor(config: Readonly<{ workspace: string; env: Readonly<{ [name: string]: string }>; graceMs?: number }>) {
    this.workspace = resolve(config.workspace)
    this.env = config.env
    this.graceMs = config.graceMs ?? DEFAULT_GRACE_MS
  }

  async spawn(launch: Launch, args: readonly string[], signal: AbortSignal): Promise<Process> {
    const sandbox = join(this.workspace, ".run")
    mkdirSync(sandbox, { recursive: true })
    // both boundaries sealed before the first byte of any program runs
    seal(this.workspace)
    seal(sandbox)
    // the copy's path IS its content address — the digest the tape law
    // already mints; identical programs collapse onto one inode
    const hex = mintHash(launch.bytes).slice("sha256:".length)
    const path = join(sandbox, hex)
    const argv = launch.interpreter.length === 0 ? [path] : [...launch.interpreter, path]
    // retained BEFORE the write — a concurrent last-process close between
    // this write and the exec must not unlink the copy under us
    this.copies.set(path, (this.copies.get(path) ?? 0) + 1)
    let child: Child
    try {
      // the copy materializes ATOMICALLY: bytes land in a temporary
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
      child = spawn(argv[0] as string, [...argv.slice(1), ...args], {
        cwd: this.workspace,
        stdio: ["pipe", "pipe", "pipe"],
        env: this.env,
        detached: true,
      }) as Child
      // "started" is a fact, not a hope: node throws some launch errnos
      // synchronously and emits others as an `error` event — both roads
      // meet ONE rejection here, never a fabricated exit (a live machine
      // watched seven mute `exit null/null` records teach nothing)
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

  /** The channel's input side: bytes land at a relative path INSIDE
   * the workspace — every segment is guarded plain, so no name can
   * walk a record out of the ring; a parent folder is born with its
   * first file. Aliases hardlink the one inode; a link that cannot
   * land falls back to its own copy rather than to a missing name. */
  place(name: string, bytes: Uint8Array, aliases: readonly string[] = []): void {
    const guard = (held: string): void => {
      const segments = held.split("/")
      if (segments.some((segment) => segment === "" || segment === "." || segment === ".." || segment.includes("\\"))) {
        throw new Error(`place: ${JSON.stringify(held)} does not stay inside the ring — a payload lands IN the workspace, never beside it`)
      }
    }
    guard(name)
    const path = join(this.workspace, name)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, bytes)
    for (const alias of aliases) {
      guard(alias)
      if (alias === name) continue
      const at = join(this.workspace, alias)
      mkdirSync(dirname(at), { recursive: true })
      try {
        unlinkSync(at)
      } catch {
        /* nothing stood there */
      }
      try {
        linkSync(path, at)
      } catch {
        writeFileSync(at, bytes)
      }
    }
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
  lingers(): boolean {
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
