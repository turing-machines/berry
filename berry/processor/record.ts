import type { Content, Draft } from "../tape/block.ts"
import { draftOf } from "../tape/block.ts"
import type { Registers } from "./registers.ts"
import type { Parsed } from "./parse.ts"

/**
 * RECORD — the step's record (P§4.7): what the executor produced, in the
 * tape's grammar, with its provenance — parents[0] the previous head (the
 * chain), the blocks the output designated (the how-provenance of the
 * step), the tag, and the registers after the step (base, frame). Under
 * U+Rep everything of the output that can influence the future must be
 * appended before the registers are overwritten; then the configuration
 * is a function of the log and replay is a fold without the oracle (T13).
 * One record per step (D8). The references the output designated by
 * handle ride as block parts — the closure law makes them parents.
 */
export const recordOf = (parsed: Parsed, registers: Registers, stop: "halt" | "trap" = "halt"): Draft => {
  const content: Content = [...parsed.content, ...parsed.refs.map((block): Content[number] => ({ kind: "block", block }))]
  const completion =
    parsed.calls.length === 0 ? { stop, content } : parsed.calls.length === 1 ? { stop, content, call: parsed.calls[0]! } : { stop, content, calls: parsed.calls }
  return draftOf(
    { kind: "output", completion, tag: registers.tag, base: registers.base, ...(registers.frame === undefined ? {} : { frame: registers.frame }) },
    "model",
    registers.head,
  )
}

/** The unparseable output, recorded as the trap it is (stop: "trap") —
 * the raw text stands in the log; the trap-record that follows it names
 * the class. */
export const trapOutputOf = (content: Content, registers: Registers): Draft => recordOf({ content, calls: [], refs: [] }, registers, "trap")
