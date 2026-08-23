import { spawn } from "node:child_process"
import type { Json } from "../tape/hash.ts"
import { idOf } from "../tape/block.ts"
import type { BlobStore } from "../tape/blob-store.ts"
import { concatBytes, descriptorOf } from "../tape/blob-store.ts"
import type { Handler, ToolDefinition } from "../processor/tools.ts"
import { argsOf, faultOf, messageOf, operandOf } from "../processor/tools.ts"
import { logOf } from "../infra/log.ts"

const log = logOf("shell")

/**
 * THE SHELL — a device of the world: one command run by the host's shell,
 * its output back as a result. The processor knows nothing of processes;
 * the command is an operand, the outcome is content — the fact (exit
 * status, cwd, milliseconds, whether the budget cut it) as json, the
 * output's words within the inline ceiling (past it, the first characters
 * as `head` beside the output's own bytes stored on the tape — load the
 * address for the whole of it), as web-fetch answers a page. A non-zero
 * exit is a FACT beside its output, never a fault — the model judges; only
 * a command that could not be started faults. The device is composed only
 * where the operator means it (BERRY_SHELL=1): on a host it is the
 * operator's own shell; in a task container the container is the sandbox.
 * Standard output and error are one stream in time order, the way a
 * terminal shows them; a budget cuts the whole process group.
 */
export const SHELL_TOOL: ToolDefinition = {
  name: "shell",
  description:
    "Run one shell command (bash -lc) in the working directory and read what it printed. The result is { exit, cwd, ms } and the output (stdout and stderr in order; a long output in slices — load the result with `from` to read on; a very long one gives `head` and the address of the whole output stored on the tape). A non-zero exit is a fact beside the output, not an error. One command per call; chain with && or ; when the steps belong together; never start a process that waits for input.",
  parameters: {
    type: "object",
    properties: {
      command: { type: "string", description: "the command line, as typed at a bash prompt" },
      cwd: { type: "string", description: "the working directory (default: the task's directory)" },
      timeout: { type: "integer", description: "seconds before the command is cut (default 120, at most 900)" },
    },
    required: ["command"],
  },
}

export const shellRun = (deps: Readonly<{ bytes: BlobStore; inlineLimit: number; cwd: string; defaultTimeoutMs?: number; maxTimeoutMs?: number; maxOutputBytes?: number }>): Handler => {
  const defaultTimeoutMs = deps.defaultTimeoutMs ?? 120_000
  const maxTimeoutMs = deps.maxTimeoutMs ?? 900_000
  const maxOutputBytes = deps.maxOutputBytes ?? 8 * 1024 * 1024 // the tape keeps the output whole up to this; past it, the tail is cut
  return async ({ args, signal }) => {
    const command = operandOf(args, "command")
    if (command === undefined || command.trim() === "") return faultOf("command_missing", { expected: 'shell { command: "…" } — one command line' })
    const cwd = operandOf(args, "cwd") ?? deps.cwd
    const asked = argsOf(args)["timeout"]
    const timeoutMs = Math.min(maxTimeoutMs, Math.max(1_000, typeof asked === "number" && asked > 0 ? asked * 1000 : defaultTimeoutMs))
    const started = Date.now()
    const chunks: Uint8Array[] = []
    let held = 0
    let cut = false
    let timedOut = false
    const exit = await new Promise<Readonly<{ code: number | null; signalName: string | null; error?: string }>>((done) => {
      let child: ReturnType<typeof spawn>
      try {
        // one stream in time order, the way a terminal shows it: the shell joins stderr to stdout before the command runs
        child = spawn("bash", ["-lc", `exec 2>&1\n${command}`], { cwd, detached: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, TERM: "dumb" } })
      } catch (error) {
        done({ code: null, signalName: null, error: messageOf(error) })
        return
      }
      const take = (chunk: Buffer): void => {
        if (held >= maxOutputBytes) {
          cut = true
          return
        }
        const room = maxOutputBytes - held
        const piece = chunk.length > room ? chunk.subarray(0, room) : chunk
        chunks.push(new Uint8Array(piece))
        held += piece.length
        if (chunk.length > room) cut = true
      }
      child.stdout?.on("data", take)
      child.stderr?.on("data", take)
      const kill = (): void => {
        try {
          process.kill(-(child.pid as number), "SIGKILL") // the whole process group: a shell and whatever it started
        } catch {
          child.kill("SIGKILL")
        }
      }
      const timer = setTimeout(() => {
        timedOut = true
        kill()
      }, timeoutMs)
      const onAbort = (): void => kill()
      signal?.addEventListener("abort", onAbort, { once: true })
      child.on("error", (error) => {
        clearTimeout(timer)
        signal?.removeEventListener("abort", onAbort)
        done({ code: null, signalName: null, error: messageOf(error) })
      })
      child.on("close", (code, signalName) => {
        clearTimeout(timer)
        signal?.removeEventListener("abort", onAbort)
        done({ code, signalName })
      })
    })
    const ms = Date.now() - started
    if (exit.error !== undefined) {
      log.fault("shell_failed", { command: command.slice(0, 120), observed: exit.error })
      return faultOf("shell_failed", { observed: exit.error.slice(0, 200), hint: "the command could not be started; check bash and the working directory" })
    }
    const output = concatBytes(chunks)
    const fact: { [key: string]: Json } = {
      exit: exit.code,
      ...(exit.signalName === null ? {} : { signal: exit.signalName }),
      ...(timedOut ? { timeout: true } : {}),
      ...(cut ? { cut: true } : {}),
      cwd,
      ms,
    }
    log.info("shell", { command: command.slice(0, 120), exit: exit.code, ms, size: output.length })
    if (output.length === 0) return { content: [{ kind: "json", value: fact }] }
    const text = new TextDecoder("utf-8", { fatal: false }).decode(output)
    if (text.length <= deps.inlineLimit) return { content: [{ kind: "json", value: fact }, { kind: "text", text }] }
    // past the ceiling: the output's own bytes on the tape, its first characters beside
    const descriptor = await descriptorOf(deps.bytes, [output], "text/plain; charset=utf-8", "world")
    return { content: [{ kind: "json", value: { ...fact, head: text.slice(0, 400) } }, { kind: "block", block: idOf(descriptor) }], appends: [descriptor] }
  }
}
