import { spawn } from "node:child_process"
import type { ChildProcessByStdio } from "node:child_process"
import { chmod, mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import type { Readable, Writable } from "node:stream"
import { fault } from "../../core/fault.ts"
import type { Bytes } from "../../core/codec.ts"
import { CODEC } from "../../core/codec.ts"
import type { ProcessId } from "../../core/names.ts"
import type { Computer, Process, ProcessEvent } from "../../ports/computer.ts"


/** §11.4: KILL follows TERM after this grace when the lifetime signal
 * ends a child that ignores the polite ask. */
const SHUTDOWN_GRACE_MS = 2000

/** §11.8: a blob whose bytes are not a program — no `#!`, not ELF —
 * never spawns; the fault states the bytes' own nature and the mend. */
const checkProgram = (program: Bytes): void => {
  const shebang = program.length >= 2 && program[0] === 0x23 && program[1] === 0x21
  const elf = program.length >= 4 && program[0] === 0x7f && program[1] === 0x45 && program[2] === 0x4c && program[3] === 0x46
  if (!shebang && !elf) {
    throw fault("program_not_executable", {
      // stream: true holds back a multibyte character the byte clip cut
      // in half — a live fault clip ended in a replacement character and
      // taught mojibake instead of the program's own lead.
      observed: new TextDecoder("utf-8").decode(program.slice(0, 24), { stream: true }),
      mend: "a program begins with #! or is an ELF binary; prose runs through sys_run, not sys_spawn",
    })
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

  constructor(config: Readonly<{ workspace: string }>) {
    // Resolved once, here: `spawn` resolves a relative command against
    // the child's own cwd, so a relative workspace would make the machine
    // look for the program inside itself — a live machine hit exactly
    // that as a mute ENOENT.
    this.workspace = resolve(config.workspace)
  }

  async spawn(_id: ProcessId, program: Bytes, args: readonly string[], signal: AbortSignal): Promise<Process> {
    checkProgram(program)
    const programs = join(this.workspace, ".programs")
    await mkdir(programs, { recursive: true })
    const path = join(programs, CODEC.blobId(program).slice("sha256:".length))
    await writeFile(path, program)
    await chmod(path, 0o755)
    const child = spawn(path, [...args], { cwd: this.workspace, stdio: ["pipe", "pipe", "pipe"] })
    // §11.5: "started" is a fact, not a hope — a launch that fails is a
    // fault naming its cause, never a fabricated exit. The same live
    // machine watched seven mute `exit null/null` records teach nothing.
    await new Promise<void>((ready, failed) => {
      child.once("spawn", ready)
      child.once("error", (error: NodeJS.ErrnoException) =>
        failed(
          fault("process_spawn_failed", {
            observed: `${error.code ?? "ERROR"}: ${String(error.message).slice(0, 200)}`,
            mend: "the program file or its #! interpreter could not be executed on this host",
          }),
        ),
      )
    })
    // §18.3: the lifetime signal ends the child — TERM, then KILL after a
    // short grace. Without a listener the shutdown abort was a signal
    // nothing heard: the child outlived its machine as an orphan and a
    // later boot marked it `lost` while it was alive.
    const onAbort = (): void => {
      child.kill("SIGTERM")
      const escalate = setTimeout(() => child.kill("SIGKILL"), SHUTDOWN_GRACE_MS)
      child.once("close", () => clearTimeout(escalate))
    }
    if (signal.aborted) onAbort()
    else {
      signal.addEventListener("abort", onAbort, { once: true })
      child.once("close", () => signal.removeEventListener("abort", onAbort))
    }
    return new HostProcess(child)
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

  /** One escalating stop: TERM on the first ask, KILL on the second. */
  async stop(): Promise<void> {
    this.child.kill(this.stopped ? "SIGKILL" : "SIGTERM")
    this.stopped = true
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
    child.on("error", (error) => push({ kind: "stderr", bytes: new TextEncoder().encode(`${String(error)}\n`) }))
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
