import type { Hash, Json } from "../tape/hash.ts"
import { isJsonRecord } from "../tape/hash.ts"
import type { Call, Completion, Content } from "../tape/block.ts"
import { callsOf, recordOfContent } from "../tape/block.ts"
import type { Handles } from "./handles.ts"
import { isHandle } from "./handles.ts"
import type { ToolDefinition } from "./tools.ts"
import { ProcessorException } from "./exceptions.ts"

/**
 * PARSE — the decode phase (P§4.8): the output is the executor's only
 * channel (E1), so every decision the executor makes — stop, call, which
 * block — is a deterministic reading of its completion against the step's
 * tool definitions (its permissions, D17) and the handle table (the
 * visible set). The adapter already put the wire's answer into the tape's
 * grammar (model/model.ts: a Completion); what it could not complete it
 * hands over as stop "trap" with the fault in the content. Outside the
 * grammar: output_overflow (the output was cut), a call to a tool not in
 * the list (unknown_tool — never executed), malformed arguments
 * (parse_failure), a handle outside the table (invisible_reference). The
 * halt/continue split is forced by the calculation; the rest of the
 * grammar is chosen (D9).
 */
export type Parsed = Readonly<{ content: Content; calls: readonly Call[]; refs: readonly Hash[] }>

const refsOf = (value: Json, handles: Handles, out: Hash[]): void => {
  if (typeof value === "string") {
    if (!isHandle(value)) return
    const hash = handles.get(value)
    if (hash === undefined) throw new ProcessorException("invisible_reference", `${value} names nothing in the window — only what is rendered or delivered may be designated`)
    if (!out.includes(hash)) out.push(hash)
    return
  }
  if (Array.isArray(value)) for (const held of value) refsOf(held, handles, out)
  else if (isJsonRecord(value)) for (const held of Object.values(value)) refsOf(held, handles, out)
}

export const parse = (completion: Completion, tools: readonly ToolDefinition[], handles: Handles): Parsed => {
  if (completion.stop !== "halt") {
    const fault = recordOfContent(completion.content)?.["fault"]
    if (fault === "max_tokens") throw new ProcessorException("output_overflow", "the output was cut at the output bound — continue it or split the work")
    throw new ProcessorException("parse_failure", `the model's turn did not complete (${typeof fault === "string" ? fault : completion.stop})`)
  }
  const refs: Hash[] = []
  const calls: Call[] = []
  for (const use of callsOf(completion)) {
    if (!tools.some((tool) => tool.name === use.tool)) throw new ProcessorException("unknown_tool", `${use.tool} is not among this step's tools`)
    if (!isJsonRecord(use.args)) throw new ProcessorException("parse_failure", `${use.tool}: the arguments are not an object`)
    refsOf(use.args, handles, refs)
    calls.push({ tool: use.tool, args: use.args })
  }
  return { content: completion.content, calls, refs }
}
