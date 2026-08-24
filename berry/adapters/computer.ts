import { spawn, spawnSync } from "node:child_process"
import { mkdirSync } from "node:fs"
import { resolve } from "node:path"
import { StringDecoder } from "node:string_decoder"
import type { Computer as ComputerPort, ComputerRequest, ComputerResult } from "../world/computer.ts"

const ISOLATOR = "bwrap"

export type ComputerOptions = Readonly<{
  root: string
  environment: Readonly<Record<string, string | undefined>>
  hidden?: readonly string[]
  isolated?: boolean
  maxOutputBytes?: number
  defaultTimeoutMs?: number
  maxTimeoutMs?: number
  terminationGraceMs?: number
}>

/** Node implementation of Computer with one bounded child lifetime. */
export class Computer implements ComputerPort {
  readonly #root: string
  readonly #environment: Readonly<Record<string, string | undefined>>
  readonly #hidden: readonly string[]
  readonly #isolated: boolean
  readonly #maxOutput: number
  readonly #defaultTimeout: number
  readonly #maxTimeout: number
  readonly #grace: number

  constructor(options: ComputerOptions) {
    this.#root = resolve(options.root)
    mkdirSync(this.#root, { recursive: true })
    this.#environment = { ...options.environment }
    this.#hidden = (options.hidden ?? []).map((path) => resolve(path))
    this.#isolated = options.isolated ?? true
    this.#maxOutput = options.maxOutputBytes ?? 1_000_000
    this.#defaultTimeout = options.defaultTimeoutMs ?? 30_000
    this.#maxTimeout = options.maxTimeoutMs ?? 300_000
    this.#grace = options.terminationGraceMs ?? 2_000
    if (!Number.isSafeInteger(this.#maxOutput) || this.#maxOutput <= 0) throw new Error("maxOutputBytes must be a positive integer")
    if (!Number.isSafeInteger(this.#defaultTimeout) || this.#defaultTimeout <= 0) throw new Error("defaultTimeoutMs must be a positive integer")
    if (!Number.isSafeInteger(this.#maxTimeout) || this.#maxTimeout < this.#defaultTimeout) throw new Error("maxTimeoutMs must be no less than defaultTimeoutMs")
    if (!Number.isSafeInteger(this.#grace) || this.#grace <= 0) throw new Error("terminationGraceMs must be a positive integer")
    if (this.#isolated && !Computer.isolationAvailable()) throw new Error("Computer isolation is unavailable; install bubblewrap or explicitly compose isolated: false")
  }

  static isolationAvailable(): boolean {
    try {
      return spawnSync(ISOLATOR, ["--ro-bind", "/", "/", "--", "/bin/true"], { stdio: "ignore", timeout: 5_000 }).status === 0
    } catch {
      return false
    }
  }

  run(request: ComputerRequest, signal?: AbortSignal): Promise<ComputerResult> {
    const cwd = resolve(this.#root, request.cwd ?? ".")
    if (cwd !== this.#root && !cwd.startsWith(`${this.#root}/`)) return Promise.reject(new Error("computer cwd escapes the workspace"))
    if (request.timeoutMs !== undefined && (!Number.isSafeInteger(request.timeoutMs) || request.timeoutMs <= 0)) return Promise.reject(new Error("computer timeout must be a positive integer"))
    const timeout = Math.min(request.timeoutMs ?? this.#defaultTimeout, this.#maxTimeout)
    const command = this.#command(cwd, request.command)
    return new Promise((resolveResult, reject) => {
      const child = spawn(command[0] as string, command.slice(1), {
        cwd,
        env: this.#environment,
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
      })
      const out = new StringDecoder("utf8")
      const err = new StringDecoder("utf8")
      let stdout = ""
      let stderr = ""
      let size = 0
      let terminal: Error | undefined
      let settled = false
      let escalation: ReturnType<typeof setTimeout> | undefined
      const signalGroup = (name: NodeJS.Signals): void => {
        try {
          if (child.pid === undefined) throw new Error("child has no process id")
          process.kill(-child.pid, name)
        } catch {
          child.kill(name)
        }
      }
      const end = (error: Error): void => {
        if (terminal !== undefined) return
        terminal = error
        signalGroup("SIGTERM")
        escalation = setTimeout(() => signalGroup("SIGKILL"), this.#grace)
      }
      const abort = (): void => end(new DOMException("computer request aborted", "AbortError"))
      const timer = setTimeout(() => end(new Error(`computer timeout after ${timeout}ms`)), timeout)
      const take = (target: "stdout" | "stderr", chunk: Buffer): void => {
        if (terminal !== undefined) return
        size += chunk.length
        if (size > this.#maxOutput) {
          end(new Error("computer output limit exceeded"))
          return
        }
        if (target === "stdout") stdout += out.write(chunk)
        else stderr += err.write(chunk)
      }
      child.stdout.on("data", (chunk: Buffer) => take("stdout", chunk))
      child.stderr.on("data", (chunk: Buffer) => take("stderr", chunk))
      child.once("error", (error) => end(error))
      child.once("close", (exitCode) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (escalation !== undefined) clearTimeout(escalation)
        signal?.removeEventListener("abort", abort)
        stdout += out.end()
        stderr += err.end()
        if (terminal !== undefined) reject(terminal)
        else resolveResult({ exitCode, stdout, stderr })
      })
      signal?.addEventListener("abort", abort, { once: true })
      if (signal?.aborted === true) abort()
    })
  }

  #command(cwd: string, command: string): readonly string[] {
    if (!this.#isolated) return ["/bin/sh", "-lc", command]
    return [
      ISOLATOR,
      "--dev-bind", "/", "/",
      ...this.#hidden.flatMap((path) => ["--tmpfs", path]),
      "--bind", this.#root, this.#root,
      "--chdir", cwd,
      "--die-with-parent",
      "--",
      "/bin/sh", "-lc", command,
    ]
  }
}
