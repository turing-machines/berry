import type { Hash } from "../tape/hash.ts"
import type { Tape } from "../tape/tape.ts"
import type { Block, Completion, Draft } from "../tape/block.ts"
import { callsOf, draftOf, encodeDraft, idOf, resultOf } from "../tape/block.ts"
import type { BlockReader } from "../tape/closure.ts"
import { readerOf, tapeEdges } from "../tape/closure.ts"
import type { WatchableTape } from "../tape/watch.ts"
import { advanceFold, chainOf, freshFold, queueSliceOf, unansweredTrap } from "./chain.ts"
import { compile } from "./compile.ts"
import { materializeAddressReferences } from "./address-reference.ts"
import { Loop } from "./loop.ts"
import { TurnAborted, WriteConflict } from "./exceptions.ts"
import type { Handler, HandlerOutcome } from "./handler.ts"
import { faultOf } from "./handler.ts"
import { TRAP_TABLE } from "./instructions.ts"
import type { Policy, WindowSelector } from "./policy.ts"
import type { Registers, RegisterWrite } from "./registers.ts"
import { writeRegister } from "./registers.ts"
import type { State } from "./state.ts"
import type { Model } from "../model/model.ts"

/**
 * The processor (§5–§7): the machine's core and the one subject — the
 * DATAPATH (Patterson–Hennessy: the register file, the memory ports, the
 * ALU and the path one cycle takes through them), composed here with its
 * LOOP (processor/loop.ts — the LLM era's agent loop, von Neumann's
 * sequencing role). One register file, one chain, one ALU (the model —
 * von Neumann's CA; in Turing's frame the finite control, the table that
 * decides what to write and whether to halt). The registers are the
 * processor's own volatile state — power-on writes them, `bind` re-writes
 * them, power-off loses them; the tape carries content and the chain's
 * facts derive from it. The step is the one appender within a cycle;
 * ports are the only other writers (§12.4). THE TAPE ACTIVATES: a
 * committed write moves the fold, and the loop's next look derives the
 * pending work from it — a hand-written wake does not exist (§12.5).
 * Step ⊥ loop (§10.4): the step is mechanics and receives operands; the
 * loop reads folds; neither chooses beyond what the POLICY
 * (processor/policy.ts) — the supervisor's slice, idle act and backoff,
 * installed by the composition — decides at the points of choice.
 */

export class Processor {
  private readonly tape: Tape
  private readonly model: Model
  private readonly table: Readonly<{ [tool: string]: Handler }>
  private readonly selectWindow: WindowSelector | undefined
  /** The loop (processor/loop.ts), driving this datapath under the policy
   * the composition installed. */
  private readonly loop: Loop
  readonly read: BlockReader
  /** The second read port (the tape's own order) — the dispatcher's and
   * every fold's road; handlers get it per call. */
  readonly scan = (): Iterable<Hash> => this.tape.scan()
  /** THE REGISTER BANKS (SMT's road: TX-2's sequences, the 6600's barrel —
   * one execution unit, N architectural register sets): volatile processor
   * state, never a derivation. Row "" is the base thread — the operator's
   * own, the row every transfer rewrites; an attached thread holds a row
   * beside it while it lives. A suspended context is not a row: its image
   * is a tape record, and a row materializes from it when the dispatcher
   * first names the thread. */
  private readonly banks = new Map<string, Registers>()
  /** The fold's checkpoint — erasable by law (§12.2): a fresh fold from
   * zero derives the same chain, and a test pins the two equal. Over
   * an append-only medium the checkpoint never invalidates, so each look
   * costs the new records alone. */
  private checkpoint = freshFold()

  /** The in-flight completion's lifetime — the console interrupt's handle. */
  private inflight: AbortController | undefined

  constructor(tape: Tape, model: Model, table: Readonly<{ [tool: string]: Handler }> = TRAP_TABLE, policy: Policy = {}) {
    this.tape = tape
    this.model = model
    this.table = table
    this.selectWindow = policy.window
    this.read = readerOf(tape)
    this.banks.set("", { bindings: new Map() })
    this.loop = new Loop(this, policy)
    this.recover()
    // THE TAPE ACTIVATES (§6, §12.5): over a watchable tape the processor
    // takes its look from every committed write — deferred a microtask so a
    // multi-record act commits whole before the loop looks; a drain
    // that throws reports through the telemetry. No writer, no route, no
    // composition remembers to wake the machine: the wire is the
    // construction. Over a bare tape (a test's, the kit's) the machine is
    // driven by hand.
    if ("watch" in tape) {
      ;(tape as Pick<WatchableTape, "watch">).watch(() => {
        queueMicrotask(() => {
          this.drain().catch((error: unknown) => policy.telemetry?.("drain_failed", { hint: String(error).slice(0, 300) }))
        })
      })
    }
  }

  /** The console interrupt's hand: abort the in-flight completion, if
   * any — best effort; the record the port commits is the truth, and a
   * late commit loses the arbiter race either way. */
  interrupt(): void {
    this.inflight?.abort()
  }

  /** Write a register file — the power-on act, a handler's writes, an
   * idle act's: something the tape already holds (a system record, a
   * disk root) becomes configuration. Not a record, not an instruction:
   * a register write. `thread` names the bank row (absent = the base
   * thread); writing an absent row materializes it. */
  writeRegisters(writes: readonly RegisterWrite[], thread = ""): void {
    const row = this.row(thread)
    for (const write of writes) writeRegister(row, write)
  }

  /** The row of a thread, materialized on first touch — the bank is
   * volatile hosting, the tape is the truth it fills from (the
   * dispatcher's init writes carry the image in). */
  private row(thread: string): Registers {
    const held = this.banks.get(thread)
    if (held !== undefined) return held
    const fresh: Registers = { bindings: new Map() }
    this.banks.set(thread, fresh)
    return fresh
  }

  /** The chain's facts, advanced to the tape's tip, beside the base
   * thread's registers — every look reads the whole tape's truth,
   * whoever wrote. */
  state(): State {
    advanceFold(this.tape, this.read, this.checkpoint)
    return { chain: chainOf(this.checkpoint), registers: this.row("") }
  }

  /** A thread's view: the one chain beside that row's registers. */
  stateOf(thread: string): State {
    advanceFold(this.tape, this.read, this.checkpoint)
    return { chain: chainOf(this.checkpoint), registers: this.row(thread) }
  }

  /** The live rows, base first — what the dispatcher may look at. */
  threads(): readonly string[] {
    return [...this.banks.keys()]
  }

  /** Drop an ended thread's row — volatile cache, never the truth; the
   * base row never drops. */
  dropRow(thread: string): void {
    if (thread !== "") this.banks.delete(thread)
  }

  /** The monitor's projection of the one global trace onto the context
   * being stepped — the dispatcher's `spawn` operand names a parallel
   * thread's context; absent is the untagged stream. A bare processor
   * selects nothing and its compiler keeps the contiguous window. */
  window(state: State, spawn?: Hash): ReadonlySet<Hash> | undefined {
    return this.selectWindow?.({ read: this.read, ...state, ...(spawn === undefined ? {} : { spawn }) })
  }

  /** Erase every materialization; the next look refolds from the tape. */
  dropCaches(): void {
    this.checkpoint = freshFold()
  }

  /**
   * The commit gate — the write arbiter (§5): a trace-extending draft must
   * stand on the current tip (CAS by content address; ABA is
   * unrepresentable). Committing moves the fold the next look reads.
   */
  commit(drafts: readonly Draft[], expect?: Readonly<{ tip: Hash | undefined }>): readonly Block[] {
    if (expect !== undefined && this.state().chain.tip !== expect.tip) throw new WriteConflict()
    const committed: Block[] = []
    const written = new Set<string>()
    for (const draft of drafts) {
      // AN EDGE POINTS ONLY AT WHAT IS WRITTEN (§3, §8) — the medium's own
      // law, not a writer's discipline: every tape edge stands already
      // or commits earlier in this very commit, so the tape's order is
      // parents-first by construction and every closure read back in
      // tape order is commit order
      for (const parent of tapeEdges(draft)) {
        if (!written.has(parent as string) && this.read(parent) === undefined) {
          throw new Error(`machine: a record names ${parent} which neither stands nor commits earlier — an edge points only at what is written`)
        }
      }
      // the block IS the draft plus the identity the write assigned (§2.1)
      const id = this.tape.append(encodeDraft(draft))
      written.add(id as string)
      committed.push({ id, parents: draft.parents, body: draft.body, provenance: draft.provenance })
      // no cache to drop: the checkpoint advances past this write on the
      // next look — the fold follows the tape by construction
    }
    return committed
  }

  /** The §3 pairing law's one road, total over BUNDLES: pairs commit in
   * ISSUE ORDER as one atomic commit — result@k leads with the result
   * before it (the first with the output itself, where the referential closure law
   * alone lays the tip), each slot's appends riding behind its result.
   * The step, recovery and the close share this composer. `from` names
   * the first slot still outstanding (recovery pairs a bundle's tail). */
  private pairTrap(output: Block, outcomes: readonly HandlerOutcome[], from: number, expect: Readonly<{ tip: Hash | undefined }>): void {
    const drafts: Draft[] = []
    let lead = expect.tip ?? output.id
    for (const [slot, outcome] of outcomes.entries()) {
      const at = from + slot
      const result = at === 0 ? resultOf(output.id, outcome.content) : resultOf(output.id, outcome.content, { at, lead })
      drafts.push(result, ...(outcome.appends ?? []))
      lead = idOf(result)
    }
    this.commit(drafts, expect)
  }

  /** Recovery (§3 pairing law): every started call gets exactly one result —
   * read forward off the tape after any interruption; a bundle's already-
   * answered slots stand and only the tail is outstanding. The pairing law is
   * total: a closed trace heals too. */
  private recover(): void {
    const chain = this.state().chain
    const dangling = unansweredTrap(this.read, chain)
    if (dangling === undefined) return
    const diagnostic = faultOf("machine_restarted", {
      hint: "the machine restarted before this call settled; verify any external effect before repeating",
    })
    this.pairTrap(dangling.output, Array.from({ length: dangling.outstanding }, () => diagnostic), dangling.answered, { tip: chain.tip })
  }

  /** The pending work (§6): queued inputs, or a trap result the model has not yet
   * answered — a continuation is outstanding until a halt ends the turn. The one
   * notation: the loop and every endpoint read busyness through here. */
  runnable(state: State): boolean {
    // a closed trace has nothing runnable: its close pair is terminal, never a
    // continuation — pending work is a live machine's concept (§6). One notation:
    // no caller re-checks status beside this
    if (state.chain.status !== "open") return false
    // an unanswered trap is not the model's pending work: the result must come
    // first — read through the pairing law's one reader
    if (unansweredTrap(this.read, state.chain) !== undefined) return false
    if (state.chain.inputQueue.length > 0) return true
    const tip = state.chain.tip === undefined ? undefined : this.read(state.chain.tip)
    return tip?.body.kind === "result"
  }

  /** The endpoint's busyness (§8): a cycle is in flight — the model's pending work,
   * or a trap standing unanswered while its handler runs. The loop never
   * reads this: the result must come first (runnable), and it cannot step a
   * held trap. A live 120s run once drew as an idle machine while the operator
   * shouted — the client reads busyness through here. */
  busy(state: State): boolean {
    return state.chain.status === "open" && (this.runnable(state) || unansweredTrap(this.read, state.chain) !== undefined)
  }

  /** One cycle (§4): compile → complete → append; on a trap the handler
   * runs read-only and the step appends its result and drafts and applies
   * its register writes — the step is the one writer of both the tape and
   * the register file. The loop hands the state it derived and, under a
   * dispatcher, the thread's operands: which row, which context tag the
   * output wears, which queue slice a settled turn draws. The step never
   * chooses, and never re-checks the pending work its one caller just
   * read. */
  async step(state: State, run?: Readonly<{ thread?: string; spawn?: Hash; consume?: readonly Hash[] }>): Promise<void> {
    const context = compile(this.read, state.chain, state.registers, this.window(state, run?.spawn))
    // the turn's lifetime spans the completion AND the handler: the
    // console interrupt reaches whichever is in flight — a discarded
    // completion throws, an interrupted handler pairs its own stated fault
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
      // NOT consume the queue; the pending work stays outstanding and readable
      const content = materializeAddressReferences(completion.content, this.read, () => this.tape.scan())
      completion = content === completion.content ? completion : { ...completion, content }
      const settled = completion.stop === "halt" || completion.stop === "trap"
      const consumed = settled ? (run?.consume ?? queueSliceOf(this.read, state.chain.inputQueue, run?.spawn)) : []
      const leads = state.chain.tip === undefined ? consumed : [state.chain.tip, ...consumed]
      const outputDraft = draftOf({ kind: "output", completion, ...(run?.spawn === undefined ? {} : { spawn: run.spawn }) }, "model", ...leads)
      const output = this.commit([outputDraft], { tip: state.chain.tip })[0] as Block
      if (completion.stop !== "trap") return
      const calls = callsOf(completion)
      if (calls.length === 0) {
        // a malformed trap pairs immediately: the pairing law is total, and
        // the fault states the shape at the point of failure
        this.pairTrap(output, [faultOf("call_missing", { hint: "a trap names its instruction: complete with call { tool, args }" })], 0, { tip: output.id })
        return
      }

      // THE BUNDLE (§4): the model declared the calls; handlers only READ
      // (§10.5), so they run overlapped — and everything RETIRES in
      // issue order: the pairs commit as one atomic commit in the bundle's
      // own order, the register writes apply slot by slot after them.
      const registers = state.registers
      const callable = Object.keys(this.table).filter(
        (name) => registers.tools === undefined || registers.tools.includes(name),
      )
      const outcomes = await Promise.all(
        calls.map(async (call, slot): Promise<HandlerOutcome> => {
          const handler = this.table[call.tool]
          if (handler === undefined) return faultOf("tool_unknown", { tool: call.tool, callable })
          if (registers.tools !== undefined && !registers.tools.includes(call.tool)) return faultOf("tool_masked", { tool: call.tool, callable })
          try {
            return await handler({ read: this.read, scan: () => this.tape.scan(), registers, callable, args: call.args, call: output.id, at: slot, signal: life.signal })
          } catch (error) {
            return faultOf("tool_failed", { detail: String(error) })
          }
        }),
      )
      this.pairTrap(output, outcomes, 0, { tip: output.id })
      for (const outcome of outcomes) this.writeRegisters(outcome.writes ?? [], run?.thread ?? "")
    } finally {
      if (this.inflight === life) this.inflight = undefined
    }
  }

  /** Run the machine until it idles (processor/loop.ts): step while a
   * cycle is runnable, preempt past the slice, answer the page fault, back
   * off the carrier, let the idle act act once; a call during a run joins
   * it and flags one more look. */
  drain(): Promise<void> {
    return this.loop.drain()
  }
}
