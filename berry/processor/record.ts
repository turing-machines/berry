import type { Completion, Content, Draft } from "../tape/block.ts"
import { callsOf, completionOf, draftOf } from "../tape/block.ts"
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
 * address ride as block parts — the closure law makes them parents.
 */
export const recordOf = (parsed: Parsed, registers: Registers, stop: "halt" | "trap" = "halt"): Draft => {
  const content: Content = [...parsed.content, ...parsed.refs.map((block): Content[number] => ({ kind: "block", block }))]
  return draftOf(
    { kind: "output", completion: completionOf(stop, content, parsed.calls), tag: registers.tag, base: registers.base, ...(registers.frame === undefined ? {} : { frame: registers.frame }), ...(registers.env === undefined ? {} : { env: registers.env }) },
    "model",
    registers.head,
  )
}

/** The unparseable output, recorded as the trap it is (stop: "trap") —
 * the turn AS SPOKEN stands in the log, words and calls alike (the record
 * is what the executor said, never what the step admitted of it; the
 * operator reads what was asked, the executor sees its own call beside
 * the refusal); it designates nothing — no edge of a refused turn — and
 * the trap-record that follows it names the class. */
export const trapOutputOf = (completion: Completion, registers: Registers): Draft => recordOf({ content: completion.content, calls: callsOf(completion), refs: [] }, registers, "trap")
