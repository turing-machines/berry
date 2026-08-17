import { fault } from "../core/fault.ts"
import type { ContentMessage } from "../core/message.ts"

/** §13.2: the fence-defect codes, minted here and consumed by the route
 * reader's fault set (machine/projection.ts) — one home, so a new fence
 * defect can never silently miss the route's classification. */
export const PROGRAM_FENCE_UNTERMINATED = "program_fence_unterminated"
export const PROGRAM_FENCE_MULTIPLE = "program_fence_multiple"

/**
 * The message program law (§13.2): one text part beginning `#!`, or one
 * Markdown-fenced code block whose body begins `#!` with prose allowed
 * around the single fence. The source is never rewritten — only the
 * transient program text omits prose and fence. This reader is the
 * STRICT one — it serves routing and kinds, where a prose message
 * must stay a prompt (§13.2: never coerced, never falling through to
 * the Model route by accident). The spawn door reads wider below.
 */
export const projectMessageProgram = (message: ContentMessage): string => {
  if (message.parts.length !== 1 || message.parts[0]?.kind !== "text") {
    throw fault("program_invalid", {
      expected: "one text part beginning #!, or prose around one #! fence",
      observed: message.parts.map((p) => p.kind),
    })
  }
  const text = message.parts[0].text
  if (text.startsWith("#!")) return text

  const lines = text.split("\n")
  const fenceLines: number[] = []
  for (let i = 0; i < lines.length; i += 1) {
    if ((lines[i] ?? "").startsWith("```")) fenceLines.push(i)
  }
  if (fenceLines.length === 0) {
    throw fault("program_invalid", {
      expected: "a #! program, ONE command line, or one fenced #! block",
      observed: lines[0]?.slice(0, 40) ?? "",
      hint: 'the value must BE the program — a #! text runs as sent; under sys_spawn a single line runs as a command from the workspace (the machine wraps it as `#!/bin/sh` + `exec <line> "$@"`, arguments in args); multi-line prose cannot be guessed into either',
    })
  }
  if (fenceLines.length % 2 !== 0) {
    throw fault(PROGRAM_FENCE_UNTERMINATED, { openedAt: fenceLines[fenceLines.length - 1] ?? 0 })
  }
  if (fenceLines.length > 2) {
    throw fault(PROGRAM_FENCE_MULTIPLE, { fences: fenceLines.length / 2 })
  }
  const open = fenceLines[0] as number
  const close = fenceLines[1] as number
  const body = lines.slice(open + 1, close).join("\n")
  if (!body.startsWith("#!")) {
    throw fault("program_fence_not_program", { expected: "a fence body beginning #!", observed: body.slice(0, 40) })
  }
  return body
}

/**
 * §13.2 at the spawn door: the gesture itself declares EXECUTE — there
 * is no Model route to protect — so ONE line that is no `#!` text IS a
 * command, projecting as `#!/bin/sh` + `exec <line> "$@"`: the shell
 * resolves what the line names on the workspace at run time (cwd is the
 * workspace; the machine still resolves no paths, §14.13), and `args`
 * ride `"$@"`. The dominant prior convicted the old refusal: a live
 * model spawned `node node_modules/@playwright/mcp/cli.js --port 8765`,
 * was refused by a hint DICTATING this exact wrapper, and burned passes
 * writing throwaway wrapper scripts — a deterministic hint is the
 * machine's own job to perform, never to dictate. Routing and kinds
 * keep the strict reader above: a prose entry is a prompt, never
 * coerced into a command.
 */
export const projectSpawnMessageProgram = (message: ContentMessage): string => {
  const only = message.parts.length === 1 && message.parts[0]?.kind === "text" ? message.parts[0].text : undefined
  if (only !== undefined) {
    const line = only.trim()
    if (line.length > 0 && !line.includes("\n") && !line.startsWith("#!")) {
      // A control operator or redirection needs the shell ALIVE for the
      // whole line — exec would replace it at the first simple command:
      // a live ticker `sleep 180 && echo "INSTALL_TICK"` became bare
      // sleep, exited wordless, and the model attributed the silent
      // exit to its detached installer. A simple command execs and
      // appends args; an operator line runs as the shell script it is,
      // args standing as its own $1….
      return /[;&|<>()]/.test(line) ? `#!/bin/sh\n${line}\n` : `#!/bin/sh\nexec ${line} "$@"\n`
    }
  }
  return projectMessageProgram(message)
}
