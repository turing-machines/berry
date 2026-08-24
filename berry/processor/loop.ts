import type { Hash } from "../tape/hash.ts"
import type { Call, Content, Draft } from "../tape/block.ts"
import { draftOf, resultOf, watchdogOf } from "../tape/block.ts"
import type { Registers } from "./registers.ts"
import { commit, isRegisterName, landingOf, onSpine, positionOf, registerNamed, registersOf, spineOf } from "./registers.ts"
import type { Deps, StepResult } from "./step.ts"
import { step } from "./step.ts"
import { ProcessorException, exceptionOf, trapRecord } from "./exceptions.ts"
import { isAddress } from "./address.ts"
import { designatedIn, writtenRefsOf } from "./parse.ts"
import type { Context } from "./compile.ts"
import { declarationOf, valueOf } from "./compile.ts"
import type { Handlers, ToolDefinition } from "./tools.ts"
import { CALL, LOAD, SET, SET_REGISTERS, STORE, argsOf, operandOf } from "./tools.ts"

/**
 * THE LOOP (P§6): run = unfold step. Dispatch after each step: calls are
 * served in issue order (the bundle law) and each answer is a result record
 * paired to the step's record; the built-in instructions of the processor
 * — load, store, set, call — are served here; every other tool is the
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
    "Read memory into your next window. `from` alone reads one record by its address — the #<12 hex> written at the start of every message, inside a result, or in a collapsed line: the record expands, its bytes verified by their own hash; a stored payload (a fetched page, a payload you were given) reads as its text, a binary one as itself when your model reads its kind; a tree (a record naming other records by name) reads as its names beside their addresses — load a child's address to read it. `from` with `to` reads a RANGE: the chain's records from `from` up to `to`, oldest first — one call in place of a walk; a range past one window's budget shows its head and names where to continue. A long record's value shows a slice and ends with where to continue: call again with that `offset`. Call it when a collapsed or referenced record matters to the answer.",
  parameters: {
    type: "object",
    properties: {
      from: { type: "string", description: "the address to read, exactly as written: #<12 hex>; with `to`, the older end of the range" },
      to: { type: "string", description: "the newer end of a range: a record of the same chain ahead of `from` — the answer is the chain from `from` to `to` inclusive, oldest first" },
      offset: { type: "integer", description: "where to continue one long record's value: the character offset the previous slice's tail named (default 0); not with `to`" },
    },
    required: ["from"],
  },
}
export const STORE_TOOL: ToolDefinition = {
  name: STORE,
  description:
    "Store words on the tape as a record of their own — off the conversation, inert until loaded — and get its address back. Use it for a value you will want later in full: a plan, a draft, a long passage — and for every structure you keep: a note that names records by address (one name and its address per line — a list, a queue, a table of results; a symbol and one address — a cell of a chain) IS that structure: every address written in it is an edge, and loading the note brings every record it names back into your window. Write only addresses your window shows — a note writing a token your window shows nowhere (invented, remembered) is refused (address_not_found), never stored: the address of a record you store arrives in the store's result, so a note that names stored records is written in a later turn; to revise a note whose names left your window, load it first. To revise, store a new note; the old one stays as history.",
  parameters: { type: "object", properties: { text: { type: "string", description: "the words to store" } }, required: ["text"] },
}
export const SET_TOOL: ToolDefinition = {
  name: SET,
  description:
    "Write your one register, `base` — the window's cursor: move it forward to a visible address; from the next turn the window shows the input you are answering, then the records after that place up to the head; what is older leaves the window and stays one load away. A message's own address moves the cursor there; the address of a value a message answered with (a stored note, a loaded record) moves it to the message that brought the value into view. Forward only: a place at or before the cursor is refused. THE MOVE CARRIES ITS STATE BY NAME: write your carry — what stands done, what is next, and the ADDRESSES you keep (your queue, your results, the next records) — in the words of the same turn: they stand after the cut and stay in your window. Refused: a bare move; a cut to this very turn (it would drop your words with it); and a move whose words name no address while the turn stores and loads nothing — an unnamed carry is not a carry, and this turn is the last moment the addresses are still in view to copy.",
  parameters: {
    type: "object",
    properties: {
      base: { type: "string", description: "the visible address to move the cursor to — the column a message begins with, or a value a message of this window answered with" },
    },
    required: ["base"],
  },
}
export const CALL_TOOL: ToolDefinition = {
  name: CALL,
  description:
    "A closed call: a child computation runs from this very record with the record at `system` as its declaration — that record's projection is the child's system text — and your `input`, when you give one, as its argument — its first message — and its final words come back as this call's result. It stands alone in its turn. `base` names where the child's WINDOW begins — \"head\": at this very call (a clean window: the child sees only its declaration, its input and its own work), \"base\": at your own base (the child sees your whole window — call it to work OVER your trajectory: a summary, a review), or a visible address (from that point of your chain). Name the declaration by address in `system` (a routine of your image, words you stored, any record you see); an address written in the input is handed to the child by reference (it can load it). `tools` narrows what the child may call (a subset of your own tools, by name); left out, it inherits yours. `frame`, left out, makes this call the child's frame — its final words return here; `frame: \"frame\"` hands the child YOUR frame: no return lands at this call — its halt returns to your caller, and at the top it is terminal.",
  parameters: {
    type: "object",
    properties: {
      system: { type: "string", description: "the ADDRESS of the record that is the child's declaration — a routine of your image (load the image to see its address), words you stored (role, procedure, what to return), any record you see; its projection becomes the child's system text" },
      base: { type: "string", description: "where the child's window begins: \"head\" — this very call, clean; \"base\" — your own base, the child sees your window; or a visible address — that point of your chain" },
      input: { type: "string", description: "the child's argument — its first message: the task and the data; an address written here is handed by reference" },
      tools: { type: "array", items: { type: "string" }, description: "the tools the child may call — a subset of your own, by name; left out, it inherits yours" },
      frame: { type: "string", description: "\"frame\" — the child continues under your own frame: no return lands at this call; left out, this call is the child's frame" },
    },
    required: ["system", "base"],
  },
}
export const INSTRUCTIONS: readonly ToolDefinition[] = [LOAD_TOOL, STORE_TOOL, SET_TOOL, CALL_TOOL]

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
      // RETURN — end_turn under a frame: the resume record on the caller's chain, the caller's registers from the
      // frame. THE TAIL FRAME LANDS PAST ITS CALLER (registers.ts landingOf): a call whose `frame` operand handed the
      // child its caller's frame never receives a value — the landing is the nearest non-tail ancestor's call; none
      // (the tail chain reaches the top) — this halt is the terminal record (exec: no way back)
      const landing = landingOf(deps.tape.read, registers.frame)
      if (landing === undefined) return registers
      const caller = registersOf(deps.tape.read, landing)
      const resume = deps.tape.append(resultOf(landing, caller.tag, [{ kind: "block", block: registers.head }]))
      move(commit(caller, resume))
      continue
    }
    for (const [at, call] of calls.entries()) {
      const slot = at === 0 ? undefined : { at, lead: registers.head }
      /** the pair of this call: a result record on the chain, by the pairing law (tape/block.ts resultOf) */
      const pair = (content: Content): Hash => deps.tape.append(resultOf(result.record, registers.tag, content, slot))
      try {
        if (call.tool === CALL) {
          if (calls.length !== 1) throw new ProcessorException("parse_failure", "a closed call stands alone in its step — this call is refused and the other calls of the bundle are answered; call again, alone in its turn")
          const args = argsOf(call.args)
          // THE FRAME NAMES THE DECLARATION AND CARRIES THE ARGUMENT: `system` is an ADDRESS — the record it names, any record,
          // is the child's declaration, its projection the child's system text (the memory is a graph of records; nothing is
          // copied into the frame, it is named) — and `input`, when given, the argument, the first message of the child's
          // window (compile reads both off this record, the frame); a procedure of arity zero runs on its declaration alone
          if (declarationOf(deps.tape.read, result.record) === undefined) throw new ProcessorException("parse_failure", `call: system must be an address — the record it names is the child's declaration, its system text: a routine of your image, words you stored, any record you see (${JSON.stringify(args["system"] ?? null).slice(0, 40)} is no address)`)
          if (args["input"] !== undefined && operandOf(call.args, "input") === undefined) throw new ProcessorException("parse_failure", "call: input, when given, must be a string — the child's argument, its first message")
          // D17: the child's list is a subset of this step's — narrowing is monotone along the frames
          const asked = args["tools"]
          if (asked !== undefined) {
            const own = new Set(result.context.tools.map((tool) => tool.name))
            if (!Array.isArray(asked) || !asked.every((name) => typeof name === "string" && own.has(name))) throw new ProcessorException("parse_failure", `call: tools must name a subset of this step's tools — ${[...own].join(", ")}`)
          }
          // THE CHILD'S WINDOW IS AN OPERAND (the lattice of forms): `base` names where the child's window begins —
          // "head": this very call (a clean window: the child sees its declaration, its argument and its own work),
          // "base": the caller's own base (the child sees the caller's stretch — the classical call), or a visible
          // address (a point of the chain). REQUIRED: a call that does not name its child's window is ambiguous
          // between two forms — refused, as a mute move is (THE MOVE CARRIES ITS STATE)
          const askedBase = operandOf(call.args, "base")
          let childBase: Hash
          if (askedBase === "head") childBase = result.record
          else if (askedBase === "base") childBase = registers.base
          else if (args["base"] === undefined || isRegisterName(askedBase)) throw new ProcessorException("parse_failure", `call: name the child's window in base — "head" starts it clean at this very call, "base" shares your whole window, a visible address starts it at that point of your chain`)
          else {
            const named = addressArg(call, "base", result.context.addresses)
            const before = deps.tape.read(result.record)?.parents[0] as Hash
            const position = positionOf(deps.tape.read, before, registers.base, named)
            if (position === undefined) throw new ProcessorException("parse_failure", `call: base ${askedBase} has no place on your chain in this window — the child's window begins at a message of YOUR window (the column it begins with), at "head", or at "base"`)
            childBase = position
          }
          // THE FRAME OPERAND MARKS THE TAIL: left out, a return lands at this call; "frame" — no value ever lands
          // here: the child's return passes this frame by, to the nearest non-tail ancestor (the tail call), and when
          // the tail chain reaches the top the child's halt is terminal (exec: the same computation under a new
          // declaration, no way back). The child's frame REGISTER is this record either way — the declaration's carrier
          if (args["frame"] !== undefined && operandOf(call.args, "frame") !== "frame") throw new ProcessorException("parse_failure", `call: frame takes only "frame" — the mark that no return lands at this call (the child's halt returns to your own caller; at the top it is terminal); left out, this call is the child's frame and its final words return here`)
          // the child: the call record is its head and frame (the declaration's carrier), the base as the operand
          // named; the TAG stays the caller's — a closed call is a subroutine of the same computation (CALL keeps the
          // ASID; the frame tells the callee's records apart), never a new process. Restore re-derives the same file
          // off the record alone (registers.ts childRegistersOf)
          move({ head: result.record, base: childBase, tag: registers.tag, frame: result.record })
          break
        }
        if (call.tool === SET) {
          // SET — the register write (MOV reg): the executor's one writable register is `base`; the write is validated
          // whole or refused whole
          const args = argsOf(call.args)
          const unknown = Object.keys(args).filter((key) => !(SET_REGISTERS as readonly string[]).includes(key))
          if (unknown.length > 0) throw new ProcessorException("parse_failure", `set: ${unknown.join(", ")} — the register you may write is base; head, tag and frame are the machine's`)
          if (args["base"] === undefined) throw new ProcessorException("parse_failure", "set: name the register to write — base")
          // THE BASE: the window's cursor INTO THE CHAIN, and any visible address has a position on it: a record of the
          // chain stands for itself, a value hanging off the chain (a stored note, a loaded record) stands where the
          // chain named it — the pair that answered, the result that loaded it (registers.ts positionOf)
          const given = operandOf(call.args, "base")
          const named = isRegisterName(given) ? registerNamed(given, registers, result.record) : addressArg(call, "base", result.context.addresses)
          if (named === undefined) throw new ProcessorException("parse_failure", `set: base ${given} — that register is empty`)
          // THE CUT KEEPS ITS CARRY (E3: between steps the executor holds nothing): the cursor to this very turn would
          // drop the turn itself — and with it the words that carry the state; refused
          if (named === result.record) throw new ProcessorException("parse_failure", "set: base head drops this very turn with the move — and your words with it; cut to a visible record instead: what stands after it, this turn's words among it, is what you keep")
          const before = deps.tape.read(result.record)?.parents[0] as Hash // the head the step compiled under: the stretch is the window, not this turn's own records
          const target = positionOf(deps.tape.read, before, registers.base, named)
          if (target === undefined) throw new ProcessorException("parse_failure", `set: base ${given} has no place on your chain in this window — no message since your base names it; to drop a finished stretch from view, set the base to a message's address (the column it begins with) or to a value a message of this window answered with — the input you are answering stays at the top of your window wherever the base stands`)
          // THE CURSOR IS A RATCHET (T12, the Lag window: deleted at the left, appended at the right): the base moves forward
          // along the chain only — a record at or before it is no move; what was moved past is read by address, never by
          // moving back. The input the run answers stands visible wherever the base is (compile: the argument), so it is a
          // lawful operand of load and citation, and a refused target here
          if (target === registers.base || !onSpine(deps.tape.read, target, registers.base)) throw new ProcessorException("parse_failure", `set: base ${given} is at or before your base — the base moves forward only; to see what you moved past, load it by address`)
          // THE MOVE CARRIES ITS STATE: between steps the executor holds nothing (E3) — what survives a move is what
          // stands after the target, and the moving turn's own words stand after it (the turn is at the head): they are
          // the one carry; a move without words is the empty turn of the cursor — refused as the empty turn is
          if (!result.parsed.content.some((part) => part.kind === "text" && part.text.trim() !== "")) throw new ProcessorException("parse_failure", "set: a bare move — the move carries your state: write it in this very turn's words (what stands done, what is next, the addresses you keep — they stand after the cut), then move")
          // THE GATE OF THE CARRY (E3, read off a live tape): what the words do not name and no call of this turn
          // stores or loads is not carried — it is dropped. A model announced its carry, named nothing, moved — the
          // queue's address went with the stretch, the child returned placeholders and the caller rebuilt the state
          // for a hundred records. This turn is the one moment the state is still in view, so the refusal lands here,
          // while everything is still one copy away — not in a gauge after the fact.
          const carried: Hash[] = []
          writtenRefsOf(result.parsed.content, result.context.addresses, carried)
          if (carried.length === 0 && !calls.some((held) => held.tool === STORE || held.tool === LOAD))
            throw new ProcessorException("parse_failure", "set: your carry names nothing — the move carries its state by name: write the addresses you keep in this very turn's words (your queue, your results, the next step's records), or store your carry with `store` in this same turn; what you drop unnamed stands one load behind the cut line only")
          // THE ANSWER NAMES WHAT THE EXECUTOR NAMED — the operand (the value or the message it moved past, in its own
          // terms, never the chain position: a live model read `base set [#… result]` as "the address of a result" and went
          // looking for it) — AND STATES WHAT THE MOVE DID (the ack is the executor's only memory of its act): how many
          // records left the window, and how many records this turn keeps by name (its designations — the carry counted
          // whole at the gate above: the operand's value in the words IS a named carry, nothing excluded)
          let dropped = 0
          for (const _ of spineOf(deps.tape.read, target, registers.base)) dropped += 1
          const kept = carried.length
          const gauge = ` — ${dropped} record${dropped === 1 ? "" : "s"} left the window, ${kept === 0 ? "none named in your carry: what you dropped stands one load behind the cut line only" : `${kept} named in your carry`}`
          move({ ...commit(registers, pair([{ kind: "text", text: "base set past" }, { kind: "block", block: named }, { kind: "text", text: gauge }])), base: target })
          continue
        }
        if (call.tool === LOAD) {
          // THE TAPE IS THE MEMORY AND THE ADDRESS ITS OPERAND: a visible name stands (the table holds nothing the tape lacks,
          // M3); a pair reads as its value. `from` alone answers with the pair naming the record — the window reads the
          // record through it, at the `offset` the call asked (the call record carries its own operands, the pair names it).
          // `from` WITH `to` CLOSES A RANGE — block transfer (S/360 MVC, git A..B): both ends records of ONE chain,
          // `from` behind `to` (onSpine, the base's own law), each standing for itself, never dereferenced to a value;
          // the pair names both ends and the window reads the stretch through it, oldest first (the walk is the
          // chain's, backward; the projection turns it to reading order — compile.ts stretchOf)
          const args = argsOf(call.args)
          const from = addressArg(call, "from", result.context.addresses)
          if (args["to"] !== undefined && args["offset"] !== undefined) throw new ProcessorException("parse_failure", "load: offset continues one record's value, to closes a range of the chain — give one or the other")
          const to = args["to"] === undefined ? undefined : addressArg(call, "to", result.context.addresses)
          // a range of ONE record reads as that record — the single load's own path (a pair resolves to its value); a
          // live model asked {from: X, to: X} and got a bare pointer line where the single load would have shown the words
          if (to === undefined || to === from) {
            move(commit(registers, pair([{ kind: "block", block: valueOf(deps.tape.read, from) }])))
            continue
          }
          if (!onSpine(deps.tape.read, to, from)) throw new ProcessorException("parse_failure", `load: from ${operandOf(call.args, "from")} does not stand behind to ${operandOf(call.args, "to")} on one chain — a range's ends are records of one chain (the column a message begins with), from the older end, to the newer; a closed call's records are their own chain, hanging off the call's resume — range within one activation, and load the resume to reach the child's records`)
          move(commit(registers, pair([{ kind: "block", block: from }, { kind: "block", block: to }])))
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
          args: call.args,
          call: result.record,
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
