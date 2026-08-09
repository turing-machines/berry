import { fault } from "../core/fault.ts"
import type { Bytes } from "../core/codec.ts"
import type { ContentMessage } from "../core/message.ts"

/**
 * Pure executable-content projection (§8, §13). A message program is either
 * one text part beginning with `#!`, or one Markdown-fenced code block whose
 * body begins with `#!`; ordinary prose may surround that single program
 * fence. The stored message is never rewritten: only the transient program
 * bytes omit the prose and outer fence. Malformed wrappers fault and never
 * fall through to an LLM route. Core never parses this syntax.
 */
const utf8 = new TextEncoder()

const FENCE_OPEN = /^```[^`]*$/
const FENCE_CLOSE = /^```\s*$/

type Fence = Readonly<{ body: string; open: number; closed: boolean }>

const scanFences = (text: string): readonly Fence[] => {
  const lines = text.split("\n")
  const fences: Fence[] = []
  let open: number | undefined
  let body: string[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    if (open === undefined) {
      if (FENCE_OPEN.test(line)) {
        open = i
        body = []
      } else if (line.trimStart().startsWith("```")) {
        throw fault("program_fence_malformed", { line: i, detail: "stray fence marker inside prose" })
      }
      continue
    }
    if (FENCE_CLOSE.test(line)) {
      fences.push({ body: body.join("\n"), open, closed: true })
      open = undefined
      continue
    }
    body.push(line)
  }
  if (open !== undefined) {
    throw fault("program_fence_malformed", { line: open, detail: "unterminated program fence" })
  }
  return fences
}

/**
 * Project one message's program bytes. Returns undefined when the message is
 * simply not program-shaped (no shebang anywhere): the caller decides what a
 * non-program means for its operation. Malformed program wrappers throw.
 */
export const projectMessageProgram = (message: ContentMessage): Bytes | undefined => {
  if (message.parts.length !== 1 || message.parts[0]!.kind !== "text") {
    const hasShebang = message.parts.some((p) => p.kind === "text" && p.text.includes("#!"))
    if (hasShebang) {
      throw fault("program_shape_invalid", {
        expected: "one text part carrying the program",
        observed: message.parts.map((p) => p.kind),
      })
    }
    return undefined
  }
  const text = message.parts[0]!.text
  if (text.startsWith("#!")) {
    return utf8.encode(text)
  }
  const fences = scanFences(text)
  const programFences = fences.filter((f) => f.body.startsWith("#!"))
  if (programFences.length === 0) return undefined
  if (programFences.length > 1) {
    throw fault("program_fence_malformed", {
      detail: "multiple program fences; a message program has exactly one",
      observed: programFences.length,
    })
  }
  return utf8.encode(programFences[0]!.body)
}

/**
 * Section 8 route derivation for a pinned user-tool implementation: a blob
 * or program-shaped message runs in Computer; a plain content message is an
 * LLM entry. Content-based derivation belongs to polymorphic user-tool
 * invocation; systools select their domain explicitly (§9).
 */
export type ActionRoute = Readonly<{ kind: "llm" }> | Readonly<{ kind: "computer"; program: Bytes | "blob" }>

export const deriveRoute = (blockType: string, message: ContentMessage | undefined): ActionRoute => {
  if (blockType === "blob") return { kind: "computer", program: "blob" }
  if (message === undefined) {
    throw fault("action_not_executable", {
      expected: "a system/user/assistant message or a blob",
      observed: blockType,
    })
  }
  const program = projectMessageProgram(message)
  if (program !== undefined) return { kind: "computer", program }
  return { kind: "llm" }
}
