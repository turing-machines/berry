import type { Hash } from "../tape/hash.ts"
import type { Call, Content, Draft } from "../tape/block.ts"
import { draftOf, resultOf, watchdogOf } from "../tape/block.ts"
import type { Registers } from "./registers.ts"
import { commit, onSpine, positionOf, registersOf } from "./registers.ts"
import type { Deps, StepResult } from "./step.ts"
import { step } from "./step.ts"
import { ProcessorException, exceptionOf, trapRecord } from "./exceptions.ts"
import { isAddress } from "./address.ts"
import { designatedIn } from "./parse.ts"
import type { Context } from "./compile.ts"
import { declarationOf, valueOf } from "./compile.ts"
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
    "Read one record by its address — the #<12 hex> written at the start of every message, inside a result, or in a collapsed line: the record expands into your next window, its bytes verified by their own hash; a stored payload (a fetched page, a payload you were given) reads as its text, a binary one as itself when your model reads its kind; a tree (a record naming other records by name) reads as its names beside their addresses — load a child's address to read it. A long record shows a slice and ends with where to continue: call again with that `from`. Call it when a collapsed or referenced record matters to the answer.",
  parameters: {
    type: "object",
    properties: {
      address: { type: "string", description: "the record's address exactly as written: #<12 hex>" },
      from: { type: "integer", description: "where to continue a long record: the character offset the previous slice's tail named (default 0)" },
    },
    required: ["address"],
  },
}
export const STORE_TOOL: ToolDefinition = {
  name: STORE,
  description:
    "Store words on the tape as a record of their own — off the conversation, inert until loaded — and get its address back. Use it for a value you will want later in full: a plan, a draft, a long passage — and for every structure you keep: a note that names records by address (one name and its address per line — a list, a queue, a table of results; a symbol and one address — a cell of a chain) IS that structure: every address written in it is an edge, and loading the note brings every record it names back into your window. Write only addresses your window shows — a note writing a token your window shows nowhere (invented, remembered) is refused (address_not_found), never stored: the address of a record you store arrives in the store's result, so a note that names stored records is written in a later turn; to revise a note whose names left your window, load it first. To revise, store a new note; the old one stays as history.",
  parameters: { type: "object", properties: { text: { type: "string", description: "the words to store" } }, required: ["text"] },
}
export const SET_BASE_TOOL: ToolDefinition = {
  name: SET_BASE,
  description:
    "Move the window's cursor forward: from the next turn on, the window shows the input you are answering, then the records after this address up to the head; everything else older leaves the window but stays reachable by address through load. Any visible address works: a message's own (the column it begins with) moves the cursor there; a value a message answered with (a stored note, a loaded record) moves it to the message that brought the value into view. The cursor only advances — a place at or before it is refused. The move carries your state: write, in the same turn's words, what you bring across — the state line (what stands done, what is next, the queue and the results by address) — a move without words is refused. Call it to drop a finished stretch of work from view.",
  parameters: { type: "object", properties: { address: { type: "string", description: "a visible address: #<12 hex> — a message's own, or a value a message of this window answered with" } }, required: ["address"] },
}
export const CALL_TOOL: ToolDefinition = {
  name: CALL,
  description:
    "A closed call: a child computation runs from this very record with the record at `system` as its declaration — that record's projection is the child's system text — and your `input`, when you give one, as its argument — its first message — and its final words come back as this call's result. It stands alone in its turn. The child sees only its declaration, its input and its own work: name the declaration by address in `system` (a routine of your image, words you stored, any record you see), put the task and the data into `input` — an address written in the input is handed to the child by reference (it can load it). `tools` narrows what the child may call (a subset of your own tools, by name); left out, it inherits yours.",
  parameters: {
    type: "object",
    properties: {
      system: { type: "string", description: "the ADDRESS of the record that is the child's declaration — a routine of your image (load the image to see its address), words you stored (role, procedure, what to return), any record you see; its projection becomes the child's system text" },
      input: { type: "string", description: "the child's argument — its first message: the task, the data, the addresses it works on; a procedure that needs none runs on its declaration alone" },
      tools: { type: "array", items: { type: "string" }, description: "the names of the tools the child may call — a subset of yours" },
    },
    required: ["system"],
  },
}
export const INSTRUCTIONS: readonly ToolDefinition[] = [LOAD_TOOL, STORE_TOOL, SET_BASE_TOOL, CALL_TOOL]

/** An address operand's name: parse admitted the call, so every address in its
 * operands stands in the table (the one gate of the visible set) — here only
 * the shape is read. */
const addressArg = (call: Call, key: string, addresses: Context["addresses"]): Hash => {
  const value = operandOf(call.args, key)
  if (!isAddress(value)) throw new ProcessorException("parse_failure", `${call.tool}: ${key} must be an address — the #<12 hex> written at the start of a message, inside a result or in a collapsed line; copy it exactly (a name like "${String(value ?? "").slice(0, 24)}" is not one). The address of your image — the records you start with — stands under your declaration when you were started with one.`)
  return addresses.get(value) as Hash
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
          if (calls.length !== 1) throw new ProcessorException("parse_failure", "a closed call stands alone in its step — this call is refused and the other calls of the bundle are answered; call again, alone in its turn")
          // THE FRAME NAMES THE DECLARATION AND CARRIES THE ARGUMENT: `system` is an ADDRESS — the record it names, any record,
          // is the child's declaration, its projection the child's system text (the memory is a graph of records; nothing is
          // copied into the frame, it is named) — and `input`, when given, the argument, the first message of the child's
          // window (compile reads both off this record, the frame); a procedure of arity zero runs on its declaration alone,
          // its first window the system text and nothing else
          if (declarationOf(deps.tape.read, result.record) === undefined) throw new ProcessorException("parse_failure", `call: system must be an address — the record it names is the child's declaration, its system text: a routine of your image, words you stored, any record you see (${JSON.stringify(argsOf(call.args)["system"] ?? null).slice(0, 40)} is no address)`)
          if (argsOf(call.args)["input"] !== undefined && operandOf(call.args, "input") === undefined) throw new ProcessorException("parse_failure", "call: input, when given, must be a string — the child's argument, its first message")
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
          // THE MOVE CARRIES ITS STATE: between steps the executor holds nothing (E3) — what survives a move is what stands
          // after the target, and the moving turn's own words are the one place the executor writes the state it brings
          // across (the state line: the queue, the results, what stands done — by address); a move with no words is the
          // empty turn of the cursor — refused as the empty turn is (D9: a silent outcome the operator cannot read)
          if (result.parsed.content.every((part) => part.kind !== "text" || part.text.trim() === "")) throw new ProcessorException("parse_failure", "set_base with no words: the move carries your state — write the state line (what stands done, what is next, the queue and the results by address) in the same turn as the call, then move; a mute move drops your own thread")
          const named = addressArg(call, "address", result.context.addresses)
          // the base is the window's cursor INTO THE CHAIN, and any visible address has a position on it: a record of the
          // chain stands for itself, a value hanging off the chain (a stored note, a loaded record) stands where the
          // chain named it last — the pair that answered, the result that loaded it (registers.ts positionOf)
          const before = deps.tape.read(result.record)?.parents[0] as Hash // the head the step compiled under: the stretch is the window, not this turn's own records
          const target = positionOf(deps.tape.read, before, registers.base, named)
          if (target === undefined) throw new ProcessorException("parse_failure", `set_base: ${operandOf(call.args, "address")} has no place on your chain in this window — no message since your base names it; to drop a finished stretch from view, set the base to a message's address (the column it begins with) or to a value a message of this window answered with — the input you are answering stays at the top of your window wherever the base stands`)
          // THE CURSOR IS A RATCHET (T12, the Lag window: deleted at the left, appended at the right): the base moves forward along
          // the chain only — a record at or before it is no move; what was moved past is read by address, never by moving back.
          // The input the run answers stands visible wherever the base is (compile: the argument), so it is a lawful operand
          // of load and citation, and a refused target here
          if (target === registers.base || !onSpine(deps.tape.read, target, registers.base)) throw new ProcessorException("parse_failure", `set_base: ${operandOf(call.args, "address")} is at or before your base — the base moves forward only; to see what you moved past, load it by address`)
          // THE ANSWER NAMES WHAT THE EXECUTOR NAMED: the pair says "base set past" and names the operand — the value or the
          // message the executor moved past, in its own terms — never the chain position (a record behind the window's edge,
          // in the machine's terms: a live model read `base set [#… result]` as "the address of a result" and went looking
          // for it); the position is the base register, carried by the next record's own `base` field (registers as nodes)
          move({ ...commit(registers, pair([{ kind: "text", text: "base set past" }, { kind: "block", block: named }])), base: target })
          continue
        }
        if (call.tool === LOAD) {
          // THE TAPE IS THE MEMORY AND THE ADDRESS ITS ONE OPERAND: a visible name stands (the table holds nothing the tape lacks,
          // M3); a pair reads as its value. The answer is the pair alone — the block part naming the record; the window reads
          // the record through it, at the `from` the call asked (the call record carries its own operands, the pair names it)
          const target = valueOf(deps.tape.read, addressArg(call, "address", result.context.addresses))
          move(commit(registers, pair([{ kind: "block", block: target }])))
          continue
        }
        if (call.tool === STORE) {
          // APPEND of a data block under the model's hand: the value stands off the chain, the pair names it by address.
          // THE NOTE IS A SAVE-POINT: the addresses written in the stored text are its designations — typed block parts of
          // the stored record, its parents by the closure law (a tree with prose) — so a load of the note, however far
          // the base has moved, brings every record it names back into the visible set. Every edge is real and no name
          // was invented: parse refused the turn if the text wrote a token the window shows nowhere (a token it shows
          // but does not name is prose in the note — copied, naming nothing)
          const text = operandOf(call.args, "text")
          if (text === undefined) throw new ProcessorException("parse_failure", "store: text must be a string")
          const named = designatedIn(text, result.context.addresses, result.context.shown).map((block): Content[number] => ({ kind: "block", block }))
          const stored = deps.tape.append(draftOf({ kind: "data", content: [{ kind: "text", text }, ...named] }, "model"))
          move(commit(registers, pair([{ kind: "block", block: stored }])))
          continue
        }
        const handler = options.handlers[call.tool]
        if (handler === undefined) throw new ProcessorException("stuck", `${call.tool} is declared but no handler answers it`)
        const outcome = await handler({
          read: deps.tape.read,
          registers,
          addresses: result.context.addresses,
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
