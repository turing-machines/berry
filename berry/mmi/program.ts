import { fault } from "../core/fault.ts"
import type { ContentMessage } from "../core/message.ts"

/**
 * The message program law (§13.2): one text part beginning `#!`, or one
 * Markdown-fenced code block whose body begins `#!` with prose allowed
 * around the single fence. The source is never rewritten — only the
 * transient program text omits prose and fence. Multiple, stray or
 * unterminated fences fault, never guessed, never falling through to the
 * Model route.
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
    throw fault("program_invalid", { expected: "a #! first line or one fenced #! block", observed: lines[0]?.slice(0, 40) ?? "" })
  }
  if (fenceLines.length % 2 !== 0) {
    throw fault("program_fence_unterminated", { openedAt: fenceLines[fenceLines.length - 1] ?? 0 })
  }
  if (fenceLines.length > 2) {
    throw fault("program_fence_multiple", { fences: fenceLines.length / 2 })
  }
  const open = fenceLines[0] as number
  const close = fenceLines[1] as number
  const body = lines.slice(open + 1, close).join("\n")
  if (!body.startsWith("#!")) {
    throw fault("program_fence_not_program", { expected: "a fence body beginning #!", observed: body.slice(0, 40) })
  }
  return body
}
