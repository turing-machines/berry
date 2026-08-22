import type { Hash } from "../tape/hash.ts"
import type { Call, Content, Draft } from "../tape/block.ts"
import { draftOf, resultOf, watchdogOf } from "../tape/block.ts"
import { walk } from "../tape/tree.ts"
import type { Registers } from "./registers.ts"
import { commit, registersOf } from "./registers.ts"
import type { Deps, StepResult } from "./step.ts"
import { step } from "./step.ts"
import { ProcessorException, exceptionOf, trapRecord } from "./exceptions.ts"
import { isHandle } from "./handles.ts"
import { designatedIn } from "./parse.ts"
import type { Context } from "./compile.ts"
import type { Handlers, ToolDefinition } from "./tools.ts"
import { CALL, LOAD, SET_BASE, STORE, argsOf, operandOf } from "./tools.ts"

/**
 * THE LOOP (P§6): run = unfold step. Dispatch after each step: calls are
 * served in issue order (the bundle law) and each answer is a result record
 * paired to the step's record; the built-in instructions of the processor
 * — load, store, set_base, call — are served here; every other tool is the
 * world's or the monitor's, served through the handler table. A step with no calls
 * halts: under HALT the run stops (the terminal record, D14); under a
 * frame it RETURNS — the closed call is the processor's mechanism (PC T5):
 * the call record is the frame, the child runs from it as head and base
 * under the caller's own tag (a subroutine, not a process — CALL keeps
 * the ASID; the frame tells its records apart), and the child's end_turn
 * writes the resume record on the caller's
 * chain (the value rides as a link) and restores the caller's registers
 * from the frame. A budget of steps is the watchdog (stop: "watchdog").
 *
 * THE INBOX: during a run the loop is the chain's one writer (W), so the
 * world's words that arrive meanwhile cannot be appended by the world —
 * the port hands the loop composers awaiting the head, and the loop
 * appends them before its next step; the next window shows them. `signal`
 * is the run's lifetime — the operator's cut reaches the oracle call and
 * the running handlers through it. `onCommit` hears every head write as it
 * happens — the register file is the machine's one mutable state, and
 * whoever shows the machine (the port, the page) mirrors it per commit,
 * not per run: a calling output stands on the page while its handler runs.
 */
export type RunOptions = Readonly<{
  handlers: Handlers
  budget: number
  signal?: AbortSignal
  inbox?: () => readonly ((head: Hash) => Draft)[]
  onCommit?: (registers: Registers) => void
}>

/** The processor's own words, declared where they are served: the four
 * definitions every composition's list carries unless a monitor narrows it
 * (D17 — the list is the permission; the ISA is in the table as a CPU's
 * instructions are in its decoder). LOAD/STORE are the ISA's memory pair:
 * memory → window, window → memory; the tape's own words stay read/append. */
export const LOAD_TOOL: ToolDefinition = {
  name: LOAD,
  description:
    "Read one record: the handle (#…) written at the start of every message, inside a result, or in a collapsed line expands into your next window, its bytes verified by their own address — a stored payload (a fetched page, a file) reads as its text. A long record shows a slice and ends with where to continue: call again with that `from`. A tree (a record naming children by name) is read by `path` under its handle: `{ handle: <the tree>, path: \"routines/research.md\" }`. Call it when a collapsed or referenced record matters to the answer.",
  parameters: {
    type: "object",
    properties: {
      handle: { type: "string", description: "the record's handle exactly as written: #<12 hex>" },
      from: { type: "integer", description: "where to continue a long record: the character offset the previous slice's tail named (default 0)" },
      path: { type: "string", description: "a slash-separated path of names under a tree's handle — reads the record the path names" },
    },
    required: ["handle"],
  },
}
export const STORE_TOOL: ToolDefinition = {
  name: STORE,
  description:
    "Store words on the tape as a record of their own — off the conversation, inert until loaded — and get its handle back. Use it for a value you will want later in full: a plan, a draft, a long passage; name it by handle and `load` it when needed.",
  parameters: { type: "object", properties: { text: { type: "string", description: "the words to store" } }, required: ["text"] },
}
export const SET_BASE_TOOL: ToolDefinition = {
  name: SET_BASE,
  description:
    "Move the window's cursor: from the next turn on, the window shows the records from this handle up to the head; everything older leaves the window but stays reachable by handle through load. Call it to drop a finished stretch of work from view.",
  parameters: { type: "object", properties: { handle: { type: "string", description: "a visible record's handle: #<12 hex>" } }, required: ["handle"] },
}
export const CALL_TOOL: ToolDefinition = {
  name: CALL,
  description:
    "A closed call: a child computation runs with the system text you give it, starting from this very record, and its final words come back as this call's result. It stands alone in its turn. The child sees only this record and its own work, so put everything it needs — role, task, what to return — into `system`. `tools` narrows what the child may call (a subset of your own tools, by name); left out, it inherits yours.",
  parameters: {
    type: "object",
    properties: {
      system: { type: "string", description: "the child's complete system text" },
      tools: { type: "array", items: { type: "string" }, description: "the names of the tools the child may call — a subset of yours" },
    },
    required: ["system"],
  },
}
export const INSTRUCTIONS: readonly ToolDefinition[] = [LOAD_TOOL, STORE_TOOL, SET_BASE_TOOL, CALL_TOOL]

/** Whether a name stands on the chain behind a head — the spine along parents[0]. */
const onChain = (read: Deps["tape"]["read"], head: Hash, name: Hash): boolean => {
  let at: Hash | undefined = head
  while (at !== undefined) {
    if (at === name) return true
    at = read(at)?.parents[0]
  }
  return false
}

/** A PAIR THAT NAMES ONE RECORD IS A POINTER TO IT: the answer of store,
 * tree or load is a result whose content is that one block part (a json
 * of metadata beside at most), and the executor keeps the PAIR's handle —
 * the column it saw — where it means the value. A load of such a pair
 * reads the record it names (one hop of the harness, as a path is), so
 * `load { handle: <the pair> }` shows the stored words, and `load { handle:
 * <the tree's pair>, path }` walks the tree. Any other result — words, a
 * fact, a fault — is read as itself. */
const valueOf = (read: Deps["tape"]["read"], name: Hash): Hash => {
  const block = read(name)
  if (block?.body.kind !== "result") return name
  const parts = block.body.content
  const named = parts.filter((part) => part.kind === "block")
  return named.length === 1 && named[0]?.kind === "block" && parts.every((part) => part.kind !== "text") ? named[0].block : name
}

/** A handle operand's name: parse admitted the call, so every handle in its
 * operands stands in the table (the one gate of the visible set) — here only
 * the shape is read. */
const handleArg = (call: Call, key: string, handles: Context["handles"]): Hash => {
  const value = operandOf(call.args, key)
  if (!isHandle(value)) throw new ProcessorException("parse_failure", `${call.tool}: ${key} must be a handle — the #<12 hex> written at the start of a message, inside a result or in a collapsed line; copy it exactly (a name like "${String(value ?? "").slice(0, 24)}" is not one). Your disk's handle stands under your declaration.`)
  return handles.get(value) as Hash
}

export const run = async (deps: Deps, start: Registers, options: RunOptions): Promise<Registers> => {
  let registers = start
  /** every head write, reported as it happens */
  const move = (next: Registers): Registers => {
    registers = next
    options.onCommit?.(next)
    return next
  }
  for (let taken = 0; taken < options.budget; taken += 1) {
    for (const compose of options.inbox?.() ?? []) move(commit(registers, deps.tape.append(compose(registers.head))))
    let result: StepResult
    try {
      result = await step(deps, registers, options.signal)
    } catch (error) {
      // the bare handler (P§6.1): a step's exception the model never sees — the oracle silent, the window
      // irreducible, the operator's cut, the tape's refusal — ends the run with a watchdog record naming the class; a monitor installs its own
      const typed = exceptionOf(error)
      if (typed === undefined) throw error
      return move(commit(registers, deps.tape.append(watchdogOf([{ kind: "json", value: { error: typed.code } }, { kind: "text", text: typed.message }], "processor", registers))))
    }
    move(result.registers)
    if (result.parsed instanceof ProcessorException) continue // the trap-record is the head; the executor sees it next
    const { calls } = result.parsed
    if (calls.length === 0) {
      if (registers.frame === undefined) return registers // HALT — the terminal record stands (D14)
      // RETURN — end_turn under a frame: the resume record on the caller's chain, the caller's registers from the frame
      const caller = registersOf(deps.tape.read, registers.frame)
      const resume = deps.tape.append(resultOf(registers.frame, caller.tag, [{ kind: "block", block: registers.head }]))
      move({ head: resume, base: caller.base, tag: caller.tag, frame: caller.frame })
      continue
    }
    for (const [at, call] of calls.entries()) {
      const slot = at === 0 ? undefined : { at, lead: registers.head }
      /** the pair of this call: a result record on the chain, by the pairing law (tape/block.ts resultOf) */
      const pair = (content: Content): Hash => deps.tape.append(resultOf(result.record, registers.tag, content, slot))
      try {
        if (call.tool === CALL) {
          if (calls.length !== 1) throw new ProcessorException("parse_failure", "a closed call stands alone in its step")
          // D17: the child's list is a subset of this step's — narrowing is monotone along the frames
          const asked = argsOf(call.args)["tools"]
          if (asked !== undefined) {
            const own = new Set(result.context.tools.map((tool) => tool.name))
            if (!Array.isArray(asked) || !asked.every((name) => typeof name === "string" && own.has(name))) throw new ProcessorException("parse_failure", `call: tools must name a subset of this step's tools — ${[...own].join(", ")}`)
          }
          // the child: the call record is its head, base and frame; the TAG stays the caller's —
          // a closed call is a subroutine of the same computation (CALL keeps the ASID; the frame
          // tells the callee's records apart), never a new process
          move({ head: result.record, base: result.record, tag: registers.tag, frame: result.record })
          break
        }
        if (call.tool === SET_BASE) {
          const target = handleArg(call, "handle", result.context.handles)
          // the base is the window's cursor INTO THE CHAIN: a record on the spine behind the head (an input, an output, a
          // result); a stored value or a tree is no cursor — the range base..head would drop nothing
          if (!onChain(deps.tape.read, registers.head, target)) throw new ProcessorException("parse_failure", `set_base: ${operandOf(call.args, "handle")} is not a record of your chain — the base is an input, an output or a result you can see; to drop a finished stretch from view, set the base to the last input you are answering`)
          move({ ...commit(registers, pair([{ kind: "text", text: "base set" }, { kind: "block", block: target }])), base: target })
          continue
        }
        if (call.tool === LOAD) {
          const root = valueOf(deps.tape.read, handleArg(call, "handle", result.context.handles)) // a visible name stands: the table holds nothing the tape lacks (M3); a pair reads as its value
          const path = operandOf(call.args, "path")
          // a path walks the tape's tree form from the visible root (tape/tree.ts); the name it answers is delivered like
          // any loaded name — verified by the tape's read — and a path that names nothing is refused
          const walked = path === undefined ? root : walk(deps.tape.read, root, path)
          if (walked === undefined) throw new ProcessorException("invisible_reference", `${path} names nothing under ${operandOf(call.args, "handle")}`)
          const target = valueOf(deps.tape.read, walked) // a path that lands on a pair reads the record the pair names

          const asked = argsOf(call.args)["from"]
          const from = typeof asked === "number" && asked > 0 ? Math.floor(asked) : 0 // the zipper's focus: the window reads the slice
          const slice = { ...(from === 0 ? {} : { from }), ...(path === undefined ? {} : { path }) }
          move(commit(registers, pair([...(Object.keys(slice).length === 0 ? [] : [{ kind: "json" as const, value: slice }]), { kind: "block", block: target }])))
          continue
        }
        if (call.tool === STORE) {
          // APPEND of a data block under the model's hand: the value stands off the chain, the pair names it by handle.
          // THE NOTE IS A SAVE-POINT: the handles written in the stored text are its designations — typed block parts of
          // the stored record, its parents by the closure law (a tree with prose) — so a load of the note, however far
          // the base has moved, brings every record it names back into the visible set
          const text = operandOf(call.args, "text")
          if (text === undefined) throw new ProcessorException("parse_failure", "store: text must be a string")
          const named = designatedIn(text, result.context.handles).map((block): Content[number] => ({ kind: "block", block }))
          const stored = deps.tape.append(draftOf({ kind: "data", content: [{ kind: "text", text }, ...named] }, "model"))
          move(commit(registers, pair([{ kind: "block", block: stored }])))
          continue
        }
        const handler = options.handlers[call.tool]
        if (handler === undefined) throw new ProcessorException("stuck", `${call.tool} is declared but no handler answers it`)
        const outcome = await handler({
          read: deps.tape.read,
          registers,
          handles: result.context.handles,
          args: call.args,
          call: result.record,
          ...(at === 0 ? {} : { at }),
          ...(options.signal === undefined ? {} : { signal: options.signal }),
        })
        for (const draft of outcome.appends ?? []) deps.tape.append(draft) // the handler's records stand before the pair that names them
        move(commit(registers, pair(outcome.content)))
      } catch (error) {
        const typed = exceptionOf(error)
        if (typed === undefined) throw error
        move(commit(registers, deps.tape.append(trapRecord(result.record, registers, typed.code, typed.message, slot))))
      }
    }
  }
  // the budget expired: the watchdog's record, standing on the tip it ends
  return move(commit(registers, deps.tape.append(watchdogOf([{ kind: "text", text: `the budget of ${options.budget} steps expired` }], "processor", registers))))
}
