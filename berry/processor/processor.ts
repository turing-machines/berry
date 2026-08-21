import type { Hash, Json } from "../tape/hash.ts"
import type { Tape } from "../tape/tape.ts"
import type { Block, Completion, Draft } from "../tape/block.ts"
import { callsOf, decodeBlock, draftOf, encodeDraft, idOf, pairOf } from "../tape/block.ts"
import type { BlockReader } from "../tape/closure.ts"
import { tapeEdges } from "../tape/closure.ts"
import type { Chain, State } from "./fold.ts"
import { advanceFold, burnOf, chainOf, freshFold, readerOf, unansweredTrap } from "./fold.ts"
import { compile, walkWindow } from "./compile.ts"
import type { Handler, HandlerOutcome, RegisterWrite } from "./instructions.ts"
import { failure, TRAP_TABLE } from "./instructions.ts"
import type { Registers } from "./registers.ts"
import { writeRegister } from "./registers.ts"
import type { Model } from "../model/model.ts"

/**
 * The processor (§5–§7): the machine's core and the one subject. One
 * register file, one chain, one ALU. The registers are the processor's own volatile state — power-on
 * writes them, `bind` re-writes them, power-off loses them; the
 * tape carries content and the chain's facts derive from it. The step is
 * the one appender within a cycle; ports are the only other writers
 * (§12.4). THE TAPE ACTIVATES: a committed write moves the fold, and the
 * loop's next look derives the debt from it — a hand-written wake does
 * not exist (§12.5).
 */

export class AdvanceRace extends Error {
  constructor() {
    super("advance race — the arbiter chose another writer; re-read the tape")
  }
}

/** The page fault of the language processor: the seat refused the
 * compiled context as larger than its window. Raised at the vendor
 * boundary — only the seat knows its tokenizer — and answered by the
 * loop with the visibility cut. */
export class ContextOverflow extends Error {}

/** The console interrupt's mark: the operator aborted the in-flight
 * completion — the loop discards the turn and re-reads; never a carrier
 * fault, never a backoff. */
class TurnAborted extends Error {}

/** The supervisor's rest program (§13; OS/360 end-of-task, 1964): when
 * the loop finds no debt, the seated program may rule the rest unearned
 * and act — the classical exit routine that runs when a program falls
 * off its end. It derives from what the machine already shows and
 * returns one commit's worth of drafts and register writes; undefined
 * is true rest. The machine knows nothing of its reasons. */
export type RestAct = Readonly<{ appends: readonly Draft[]; writes?: readonly RegisterWrite[] }>
export type RestProgram = (view: Readonly<{ read: BlockReader; registers: Registers; chain: Chain }>) => RestAct | undefined | Promise<RestAct | undefined>

/** Several rest programs, one seam: the first that rules the rest
 * unearned acts; its commit changes what the next look derives, so the
 * others get their look then. */
export const restOf =
  (...programs: readonly RestProgram[]): RestProgram =>
  async (view) => {
    for (const program of programs) {
      const act = await program(view)
      if (act !== undefined) return act
    }
    return undefined
  }

export class Processor {
  private readonly tape: Tape
  private readonly model: Model
  private readonly table: Readonly<{ [tool: string]: Handler }>
  readonly read: BlockReader
  /** The register file: volatile processor state, never a derivation. */
  private registers: Registers
  /** The fold's checkpoint — erasable by law (§12.2): a fresh fold from
   * zero derives the same chain, and a witness pins the two equal. Over
   * an append-only medium the checkpoint never invalidates, so each look
   * costs the new records alone. */
  private fold = freshFold()

  /** The in-flight completion's lifetime — the console interrupt's handle. */
  private inflight: AbortController | undefined
  private running = false

  /** The supervisor's slice (§13, 1964): the most cycles one turn may
   * burn before the loop cuts it. Seated by the composition — the
   * monitor's policy as a number; the loop enforces. */
  private readonly budget: number

  /** The seated rest program — the monitor's, or none. */
  private readonly rest: RestProgram | undefined

  /** The diagnostics tap: what the tape must not carry (transport noise,
   * irreducible faults) still reaches the diary — the composition seats
   * a logger here; the core stays layer-clean. */
  private readonly tap: ((fault: string, detail: { readonly [key: string]: Json }) => void) | undefined

  /** The carrier backoff (the legacy failure ladder's redo rung):
   * volatile loop policy — doubles to a cap, resets on a served cycle. */
  private readonly patienceFloor: number
  private patience: number

  constructor(
    tape: Tape,
    model: Model,
    table: Readonly<{ [tool: string]: Handler }> = TRAP_TABLE,
    budget = 64,
    rest?: RestProgram,
    opts?: Readonly<{ tap?: (fault: string, detail: { readonly [key: string]: Json }) => void; patienceMs?: number }>,
  ) {
    this.tape = tape
    this.model = model
    this.table = table
    this.budget = Number.isFinite(budget) ? Math.max(1, Math.floor(budget)) : 64
    this.rest = rest
    this.tap = opts?.tap
    this.patienceFloor = Math.max(1, opts?.patienceMs ?? 1000)
    this.patience = this.patienceFloor
    this.read = readerOf(tape)
    this.registers = { bindings: new Map() }
    this.recover()
  }

  /** The console interrupt's hand: abort the in-flight completion, if
   * any — best effort; the record the port lands is the truth, and a
   * late commit loses the arbiter race either way. */
  interrupt(): void {
    this.inflight?.abort()
  }

  /** Write the register file — the power-on act and nothing more.
   * Something the tape already holds (a system record, a disk root)
   * becomes configuration. Not a record, not an instruction: a register
   * write from the world. */
  writeRegisters(writes: readonly RegisterWrite[]): void {
    for (const write of writes) writeRegister(this.registers, write.name, write.block, write.tools)
  }

  /** The chain's facts, advanced to the tape's edge, beside the live
   * registers — every look reads the whole tape's truth, whoever wrote. */
  state(): State {
    advanceFold(this.tape, this.read, this.fold)
    return { chain: chainOf(this.fold), registers: this.registers }
  }

  /** Erase every materialization; the next look refolds from the tape. */
  dropCaches(): void {
    this.fold = freshFold()
  }

  /**
   * The commit gate — the write arbiter (§5): a trace-extending draft must
   * stand on the current tip (CAS by content address; ABA is
   * unrepresentable). Committing moves the fold the next look reads.
   */
  commit(drafts: readonly Draft[], expect?: Readonly<{ tip: Hash | undefined }>): readonly Block[] {
    if (expect !== undefined) {
      const current = this.state().chain
      if (current.tip !== expect.tip) throw new AdvanceRace()
    }
    const landed: Block[] = []
    const landing = new Set<string>()
    for (const draft of drafts) {
      // AN EDGE POINTS ONLY AT WHAT IS WRITTEN (§3, §8) — the medium's own
      // law, not a writer's discipline: every tape edge stands already
      // or lands earlier in this very commit, so the tape's order is
      // parents-first by construction and every closure read back in
      // tape order is in landing order
      for (const parent of tapeEdges(draft)) {
        if (!landing.has(parent as string) && this.read(parent) === undefined) {
          throw new Error(`machine: a record names ${parent} which neither stands nor lands earlier — an edge points only at what is written`)
        }
      }
      const bytes = encodeDraft(draft)
      const id = this.tape.append(bytes)
      landing.add(id as string)
      const block = decodeBlock(id, bytes)
      if (block === undefined) throw new Error("machine: the one serializer produced an unreadable record")
      landed.push(block)
      // no cache to drop: the checkpoint advances past this write on the
      // next look — the fold follows the tape by construction
    }
    return landed
  }

  /** The §3 pairing law's one road, total over BUNDLES: pairs land in
   * ISSUE ORDER as one atomic commit — result@k leads with the pair
   * before it (the first with the output itself, where the exposure law
   * alone lays the edge), each slot's appends riding behind its pair.
   * The step, recovery and the close share this composer. `from` names
   * the first slot still owed (recovery pairs a bundle's tail). */
  private pairTrap(output: Block, outcomes: readonly HandlerOutcome[], from: number, expect?: Readonly<{ tip: Hash | undefined }>): void {
    const drafts: Draft[] = []
    let lead = expect?.tip ?? output.id
    for (const [slot, outcome] of outcomes.entries()) {
      const at = from + slot
      const pair = at === 0 ? pairOf(output.id, outcome.content) : pairOf(output.id, outcome.content, { at, lead })
      drafts.push(pair, ...(outcome.appends ?? []))
      lead = idOf(pair)
    }
    this.commit(drafts, expect)
  }

  /** Recovery (§3 pairing law): every started call gets exactly one result —
   * read forward off the tape after any interruption; a bundle's already-
   * answered slots stand and only the tail is owed. The pairing law is
   * total: a closed trace heals too. */
  private recover(): void {
    const dangling = unansweredTrap(this.read, this.state().chain)
    if (dangling === undefined || dangling.output.body.kind !== "output") return
    const owed = Math.max(1, callsOf(dangling.output.body.completion).length) - dangling.answered
    const teaching = failure("machine_restarted", {
      hint: "the machine restarted before this call settled; verify any external effect before repeating",
    })
    this.pairTrap(dangling.output, Array.from({ length: owed }, () => teaching), dangling.answered, { tip: this.state().chain.tip })
  }

  /** The debt (§6): queued inputs, or a trap result the model has not yet
   * answered — a continuation is owed until a halt ends the turn. The one
   * spelling: the loop and every door read busyness through here. */
  owes(state: State): boolean {
    // a closed trace owes nothing: its close pair is terminal, never a
    // continuation — debt is a live machine's concept (§6). One spelling:
    // no caller re-checks status beside this
    if (state.chain.status !== "open") return false
    // an unanswered trap is not the model's debt: the pair must come
    // first — read through the pairing law's one reader
    if (unansweredTrap(this.read, state.chain) !== undefined) return false
    if (state.chain.inputQueue.length > 0) return true
    const tip = state.chain.tip === undefined ? undefined : this.read(state.chain.tip)
    return tip?.body.kind === "result"
  }

  /** The door's busyness (§8): a cycle is in flight — the model's debt,
   * or a trap standing unanswered while its handler runs. The loop never
   * reads this: the pair must come first (owes), and the chooser cannot
   * step a held trap. A live 120s run once drew as an idle machine while
   * the operator shouted — the glass reads busyness through here. */
  busy(state: State): boolean {
    return state.chain.status === "open" && (this.owes(state) || unansweredTrap(this.read, state.chain) !== undefined)
  }

  /** The supervisor's own boundary output, spelled once (§4 watchdog: an
   * external counter expired — the budget's or the window's): a machine-
   * provenance cut on the tip, consuming nothing. */
  private supervisorCut(state: State, fault: string, detail: { readonly [key: string]: Json }): void {
    const cut = draftOf(
      { kind: "output", completion: { stop: "watchdog", content: failure(fault, detail).content } },
      "processor",
      ...(state.chain.tip === undefined ? [] : [state.chain.tip]),
    )
    this.commit([cut], { tip: state.chain.tip })
  }

  /** One cycle (§4): compile → complete → append; on a trap the handler
   * runs read-only and the step appends its result and drafts and applies
   * its register writes — the step is the one writer of both planes. The
   * loop hands the state it derived: the step never chooses, and never
   * re-checks the debt its one caller just read. */
  private async step(state: State): Promise<void> {
    const context = compile(this.read, state)
    // the turn's lifetime spans the completion AND the handler: the
    // console interrupt reaches whichever is in flight — a discarded
    // completion throws, a cut handler pairs its own taught fault
    const life = new AbortController()
    this.inflight = life
    try {
      let completion: Completion
      try {
        completion = await this.model.complete(context, life.signal)
      } catch (error) {
        if (life.signal.aborted) throw new TurnAborted()
        throw error
      }
      // §4: watchdog and policy are faults, not halts — a faulted turn does
      // NOT consume the queue; the debt stays owed and readable
      const settled = completion.stop === "halt" || completion.stop === "trap"
      const consumed = settled ? state.chain.inputQueue : []
      const leads = state.chain.tip === undefined ? consumed : [state.chain.tip, ...consumed]
      const outputDraft = draftOf({ kind: "output", completion }, "model", ...leads)
      const [output] = this.commit([outputDraft], { tip: state.chain.tip })
      if (completion.stop !== "trap" || output === undefined) return
      const calls = callsOf(completion)
      if (calls.length === 0) {
        // a malformed trap pairs immediately: the pairing law is total, and
        // the fault teaches the shape at the point of failure
        this.pairTrap(output, [failure("call_missing", { hint: "a trap names its instruction: complete with call { tool, args }" })], 0, { tip: output.id })
        return
      }

      // THE BUNDLE (§4): the seat declared the calls; handlers only READ
      // (§10.5), so they run overlapped — and everything RETIRES in
      // issue order: the pairs land as one atomic commit in the bundle's
      // own order, the register writes apply slot by slot after them.
      const registers = this.registers
      const callable = Object.keys(this.table).filter(
        (name) => registers.tools === undefined || registers.tools.includes(name),
      )
      const outcomes = await Promise.all(
        calls.map(async (call): Promise<HandlerOutcome> => {
          const handler = this.table[call.tool]
          if (handler === undefined) return failure("tool_unknown", { tool: call.tool, callable })
          if (registers.tools !== undefined && !registers.tools.includes(call.tool)) return failure("tool_masked", { tool: call.tool, callable })
          try {
            return await handler({ read: this.read, registers, args: call.args, call: output.id, signal: life.signal })
          } catch (error) {
            return failure("tool_failed", { detail: String(error) })
          }
        }),
      )
      this.pairTrap(output, outcomes, 0, { tip: output.id })
      for (const outcome of outcomes) this.writeRegisters(outcome.writes ?? [])
    } finally {
      if (this.inflight === life) this.inflight = undefined
    }
  }

  /** The page fault's answer (§4 family): the seat refused the compiled
   * context as larger than its window, so the visibility cursor advances
   * to the middle of the current window and a machine watchdog output
   * records the act — the window was the external counter that expired.
   * The cut consumes nothing; the turn retries smaller; repeated
   * overflows halve again until the window fits. The tape keeps
   * everything: a load by address reaches behind the cursor. Returns
   * false when nothing is left to cut. */
  private overflowCut(state: State): boolean {
    // the window IS the compiler's walk: the cut lands on a chain block
    // the next compile will meet — never on material the walk skips
    const walk = walkWindow(this.read, state.chain.tip, this.registers.after).map((frame) => frame.block.id)
    const half = walk[Math.floor(walk.length / 2)]
    if (half === undefined || state.chain.tip === undefined) return false // irreducible: the caller backs off
    this.supervisorCut(state, "context_overflow", {
      after: half as string,
      hint: "the compiled context exceeded the seat's window; the visibility cursor advanced — the window now starts here, the tape keeps everything (a load by address reaches behind the cursor), and bind after moves it further",
    })
    this.writeRegisters([{ name: "after", block: half }])
    return true
  }

  /** The loop (§6): policy. The debt is a DERIVATION — each look refolds
   * whether the machine owes a cycle; no worklist exists, so power-on
   * resumption is simply a fact the first look reads. The step never
   * chooses; the chooser never steps. The supervisor rides here too
   * (§13, 1964): the chooser is the one who can refuse a slice. */
  async settle(): Promise<void> {
    if (this.running) return
    this.running = true
    try {
      for (;;) {
        const state = this.state()
        if (!this.owes(state)) {
          // the supervisor's end-of-task look: a seated rest program may
          // rule the rest unearned and act once — its commit changes what
          // the next look derives, so a fire cannot repeat itself
          const act = await this.rest?.({ read: this.read, registers: this.registers, chain: state.chain })
          if (act === undefined) return
          this.commit(act.appends, { tip: state.chain.tip })
          this.writeRegisters(act.writes ?? [])
          continue
        }
        try {
          const burned = burnOf(this.read, state.chain)
          if (burned >= this.budget) {
            // the budget's cut: the machine's own output ends the slice —
            // it consumes nothing, so the world's words stay queued, and
            // it stands as the next slice's boundary, so standing work
            // buys a fresh slice while a pure trap loop goes honestly
            // idle. The model knows nothing at the cut; the trace tells
            // it on its next compile.
            this.supervisorCut(state, "budget_exhausted", {
              cycles: burned,
              hint: "the turn burned its whole slice without a halt; the machine idles until the world writes — next slice, conclude with what stands",
            })
            continue
          }
          await this.step(state)
          this.patience = this.patienceFloor // a served cycle resets the ladder
        } catch (error) {
          // §5 advancement law: the arbiter chose another writer — the
          // loser re-reads the tape, and this look is the re-read
          if (error instanceof AdvanceRace) continue
          // the console interrupt: the operator pulled the wire — the
          // turn is discarded, the next look reads the cut the port landed
          if (error instanceof TurnAborted) {
            this.tap?.("turn_interrupted", {})
            continue
          }
          // the page fault: answered with the visibility cut; an
          // irreducible overflow falls through to the carrier backoff so
          // nothing hot-loops
          if (error instanceof ContextOverflow && this.overflowCut(state)) continue
          // the machine check: the carrier failed or hung — no completion
          // exists, so nothing lands on the tape (transport noise never
          // pollutes the record); the machine always runs — the retry
          // backs off to a cap and the diary says why
          this.tap?.(error instanceof ContextOverflow ? "context_overflow_irreducible" : "carrier_fault", {
            hint: String(error).slice(0, 200),
            backoffMs: this.patience,
          })
          await new Promise<void>((wake) => setTimeout(wake, this.patience))
          this.patience = Math.min(this.patience * 2, 60_000)
        }
      }
    } finally {
      this.running = false
    }
  }
}
