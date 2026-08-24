import { test } from "node:test"
import assert from "node:assert/strict"
import type { Hash } from "../tape/hash.ts"
import type { Completion } from "../tape/block.ts"
import { contentOfBody, draftOf, idOf } from "../tape/block.ts"
import { openTape } from "../tape/tape.ts"
import { MemoryBlobStore, MemoryMedium } from "../adapters/memory-storage.ts"
import type { Context } from "../processor/compile.ts"
import type { Model } from "../model/model.ts"
import type { RefStore } from "../processor/ref.ts"
import { createProcessor } from "../processor/processor.ts"
import { addressOf } from "../processor/address.ts"

/**
 * I14 in full — UNIVERSALITY (P§9; T-OneRegPDA, CO T16, Hopcroft–Ullman
 * two-stack = TM): a FINITE table κ — the executor as a function of its
 * window and nothing else — simulates a Turing machine whose tape is TWO
 * CHAINS of records on this tape (the left and the right stack, the head
 * at the right's top; tape = reverse(left) ++ right), through the
 * processor's own words alone: a cell is a STORED NOTE — the symbol and
 * the address of the rest of the stack (`store { text: "1 #rest" }` — the
 * chain numeral; the written address is an edge, the cons of a language
 * machine); push = one `store`, read/pop = one `load` (the symbol and the
 * rest arrive in one hop), the state and the two tops ride
 * the executor's own words (written addresses are edges, so they stay
 * visible), and `set_base` each cycle keeps the window a constant size
 * while the tape grows without bound. The machine below increments a
 * binary number in place (scan right to the blank, carry left) — the
 * carry walks the whole tape, so both stacks move both ways. The mutation
 * this witness catches: a window that is a suffix (no base, no links)
 * cannot run this table past W.
 */

const scripted = (table: (context: Context, turn: number) => Completion): Model & { seen: Context[]; calls: number } => {
  const model = {
    seen: [] as Context[],
    calls: 0,
    async complete(context: Context): Promise<Completion> {
      model.calls += 1
      model.seen.push(context)
      return table(context, model.calls)
    },
  }
  return model
}
const memoryRef = (): RefStore => {
  let held: Hash | undefined
  return { read: () => held, write: (hash) => void (held = hash) }
}

type Cell = Readonly<{ sym: string; rest: string }>
const ADDRESS = "#[0-9a-f]{12,64}"
/** the executor's own last words — its registers between cycles */
const ownWords = (context: Context): string => [...context.messages].reverse().find((m) => m.role === "assistant")?.blocks.map((b) => (b.type === "text" ? b.text : "")).join("") ?? ""
const lastTool = (context: Context): string => [...context.messages].reverse().find((m) => m.role === "tool")?.blocks.map((b) => (b.type === "tool_result" ? b.content : "")).join("") ?? ""
/** a loaded cell: `[#…] 1 #rest [#rest data …]` — the note's words, the symbol and the address; the bottom marker reads as words */
const cellOf = (text: string): Cell | undefined => {
  const m = new RegExp(`^\\[${ADDRESS}\\] ([01B]) (${ADDRESS})`).exec(text)
  if (m) return { sym: m[1] as string, rest: m[2] as string }
  return /\] bottom/.test(text) ? { sym: "B", rest: "" } : undefined // the bottom: blank under the head, the stack stays empty
}
/** a store's pair: the new cell's address — the note's data record, as the pair's collapsed line shows it */
const pushedOf = (text: string): string | undefined => [...text.matchAll(new RegExp(`\\[(${ADDRESS}) data`, "g"))].at(-1)?.[1]

/** δ of the binary increment: scanR moves right to the blank; carry moves left, 1→0 on, 0→1 halt, B→1 halt */
const delta = (q: string, sym: string): Readonly<{ write: string; move: "R" | "L" | "halt"; next: string }> => {
  if (q === "scanR") return sym === "B" ? { write: "B", move: "L", next: "carry" } : { write: sym, move: "R", next: "scanR" }
  if (sym === "1") return { write: "0", move: "L", next: "carry" }
  return { write: "1", move: "halt", next: "halt" }
}

/** THE FINITE TABLE: reads its state off its own words and the last result; issues at most one store or one load (+ set_base) per turn. */
const table = (context: Context): Completion => {
  const words = ownWords(context)
  const m = new RegExp(`q=(\\w+) L=(${ADDRESS}) R=(${ADDRESS}) phase=(\\w+)`).exec(words)
  const prev = /^\[(#[0-9a-f]{12,64})\]/.exec(words)?.[1] // the last cycle's record: the base moves here
  const say = (q: string, L: string, R: string, phase: string, ...calls: readonly { tool: string; args: Record<string, unknown> }[]): Completion => {
    const content = [{ kind: "text" as const, text: `q=${q} L=${L} R=${R} phase=${phase}` }]
    const all = calls.map((c) => ({ tool: c.tool, args: c.args as never }))
    return all.length === 0 ? { stop: "halt", content } : all.length === 1 ? { stop: "halt", content, call: all[0]! } : { stop: "halt", content, calls: all }
  }
  const load = (address: string) => ({ tool: "load", args: { from: address } })
  const push = (sym: string, rest: string) => ({ tool: "store", args: { text: `${sym} ${rest}` } })
  const rebase = prev === undefined ? [] : [{ tool: "set_base", args: { address: prev } }]
  if (m === null) {
    // birth: the bottom and the input's top are the two names the system text holds, in order
    const named = [...context.system.matchAll(new RegExp(`\\[(${ADDRESS}) data`, "g"))].map((held) => held[1] as string)
    const [bottom, start] = named as [string, string]
    return say("scanR", bottom, start, "read", load(start))
  }
  const [, q, L, R, phase] = m as unknown as [string, string, string, string, string]
  const result = lastTool(context)
  if (phase === "read") {
    const cell = cellOf(result) as Cell
    const rest = cell.rest === "" ? R : cell.rest // under the blank the right stack stays the bottom
    const { write, move, next } = delta(q, cell.sym)
    if (move === "R") return say(next, L, rest, "pushL", push(write, L)) // the written symbol joins the left stack; the head moves onto the rest
    if (move === "L") return say(next, L, rest, "pushR", push(write, rest)) // the written symbol stands under the head; then the left top becomes the head
    return say(next, L, rest, "pushHalt", push(write, rest))
  }
  if (phase === "pushL") return say(q, pushedOf(result) as string, R, "read", ...rebase, load(R))
  if (phase === "pushR") return say(q, L, pushedOf(result) as string, "popL", ...rebase, load(L))
  if (phase === "popL") {
    const cell = cellOf(result) as Cell
    const restL = cell.rest === "" ? L : cell.rest
    return say(q, restL, R, "pushR2", push(cell.sym, R)) // the left top moves onto the right stack: it is the head now
  }
  if (phase === "pushR2") return say(q, L, pushedOf(result) as string, "read", ...rebase, load(pushedOf(result) as string))
  return say("halt", L, pushedOf(result) as string, "done") // pushHalt: the final cell stands; the run ends with these words
}

test("I14 — universality: a finite table runs a Turing machine on two chains of records through store/load/set_base alone — a cell is a stored note, the cons of this machine; the window stays a constant size while the tape grows; the result is on the tape", async () => {
  const tape = openTape(new MemoryMedium(), new MemoryBlobStore())
  const input = "1".repeat(14) // the carry walks the whole number: 2^14 − 1 + 1 = 1 followed by 14 zeros
  const bottom = tape.append(draftOf({ kind: "data", content: [{ kind: "text", text: "bottom" }] }, "world"))
  let right: Hash = bottom
  for (const bit of [...input].reverse()) right = tape.append(draftOf({ kind: "data", content: [{ kind: "text", text: `${bit} ${addressOf(right)}` }, { kind: "block", block: right }] }, "world")) // the right stack, head at the first bit: cells as notes
  const model = scripted(table)
  const processor = createProcessor({ tape, ref: memoryRef(), model, tools: [] })
  const genesis = processor.genesis([{ kind: "text", text: "increment the binary number on your tape: " }, { kind: "block", block: bottom }, { kind: "block", block: right }])
  const end = await processor.run(genesis, { handlers: {}, budget: 1000 })
  const words = ownWords(processor.compile(end))
  assert.match(words, /q=halt/)
  // decode the tape from the final words: reverse(left) ++ right, through the very addresses the executor wrote
  const addresses = processor.compile(end).addresses
  const [, L, R] = new RegExp(`q=halt L=(${ADDRESS}) R=(${ADDRESS})`).exec(words) as RegExpExecArray
  const chainOf = (address: string): string[] => {
    const out: string[] = []
    let at = addresses.get(address as string)
    while (at !== undefined) {
      const block = tape.read(at)!
      const words = contentOfBody(block.body).map((p) => (p.kind === "text" ? p.text : "")).join("")
      if (words === "bottom") break
      const rest = contentOfBody(block.body).find((p) => p.kind === "block")
      out.push(words.split(" ")[0] as string) // the note's symbol; its one edge is the rest
      at = rest?.kind === "block" ? rest.block : undefined
    }
    return out
  }
  const tapeNow = [...chainOf(L as string).reverse(), ...chainOf(R as string)].join("").replace(/B+$/, "")
  assert.equal(tapeNow, "1" + "0".repeat(14))
  // the window never grew: a constant number of messages whatever the tape's length; the tape grew with every cell
  const widest = Math.max(...model.seen.map((c) => c.messages.length))
  assert.ok(widest <= 7, `the window held ${widest} messages`)
  assert.ok(model.calls >= 3 * (2 * input.length)) // ≥ 3 turns per TM step, ≥ 2n steps
  assert.ok(processor.replay(end.head).length === model.calls) // every window the table saw replays from the log
  assert.ok(idOf(tape.read(end.head)!) !== undefined)
})
