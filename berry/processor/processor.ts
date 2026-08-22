import type { Hash } from "../tape/hash.ts"
import type { Block, Call, Completion, Draft } from "../tape/block.ts"
import { callsOf, draftOf, encodeDraft, resultOf } from "../tape/block.ts"
import type { BlockReader } from "../tape/closure.ts"
import { readerOf, tapeEdges } from "../tape/closure.ts"
import type { Tape } from "../tape/tape.ts"
import type { WatchableTape } from "../tape/watch.ts"
import type { Model } from "../model/model.ts"
import type { Chain, FoldState } from "./chain.ts"
import { advanceFold, chainOf, foldStart, queueSliceOf, unansweredTrap } from "./chain.ts"
import { compile } from "./compile.ts"
import { TurnAborted, WriteConflict } from "./exceptions.ts"
import type { Handler, HandlerOutcome } from "./handler.ts"
import { faultOf, messageOf } from "./handler.ts"
import { TRAP_TABLE } from "./instructions.ts"
import type { Sequencer } from "./loop.ts"
import { sequencerOf } from "./loop.ts"
import type { Policy } from "./policy.ts"
import type { Registers } from "./registers.ts"
import { writeRegister } from "./registers.ts"
import { admit } from "./resolve.ts"
import type { Configuration, State } from "./state.ts"

/**
 * THE PROCESSOR (§11) — the composition: datapath plus loop; this is the
 * exported surface. It sees the medium through three ports and nothing
 * else: `read` by address, `scan` in tape order, `append` — the one write,
 * held by the step and the arbiter alone (nothing else reaches it by
 * types). It holds ONE register file of its own — the architectural
 * state; other files arrive in the configuration, the mechanism knows no
 * threads. There is no write method: the write road is the function
 * writeRegister applied to the file state() hands out by reference —
 * power-on, the dispatcher; the step writes the configuration's file by
 * the same road.
 *
 * The cycle — compile → complete → pair → writes — obeys:
 *   - THE PAIR LAW (total): every started call gets exactly one result; a
 *     bundle (VLIW — the model declares the parallelism) answers in issue
 *     order, slot by `at`; after a restart recovery pairs the unanswered
 *     tail with the processor's own diagnosis (its provenance says so);
 *   - ONE APPENDER: inside the cycle only the step writes; outside it,
 *     only the ports;
 *   - THE ARBITER (CAS): a commit stands on the tip; the loser re-reads —
 *     ABA is unrepresentable (A1);
 *   - CONSUMPTION: a settled turn (halt|trap) draws its own tag's queue
 *     slice on the configuration's snapshot — one point of application;
 *     another stream's mail cannot be drawn, by construction;
 *   - THE TAG: the cycle's output wears the configuration's tag (in the
 *     body field `spawn` — the upper floor's word); the bare processor
 *     neither writes nor reads tags, except for the slice law.
 *
 * Waking is by construction: over a watchable medium every committed
 * record — whoever wrote it — moves the fold, and the loop's next look
 * derives the work from the medium. A hand-written wake does not exist.
 */

/** A cycle in flight: the tip it stands on (advancing as it commits) and
 * the wire the operator may cut. */
type Flight = { tip: Hash | undefined; controller: AbortController }

const watchable = (tape: Tape): tape is Tape & Pick<WatchableTape, "watch"> => typeof (tape as { watch?: unknown }).watch === "function"

export class Processor {
  readonly read: BlockReader
  readonly scan: Tape["scan"]
  private readonly tape: Tape
  private readonly model: Model
  private readonly table: Readonly<{ [tool: string]: Handler }>
  /** The one file of the processor's own — volatile, fresh at power-on. */
  private readonly registers: Registers = { bindings: new Map() }
  /** The fold's checkpoint — erasable, restored bit for bit by a refold. */
  private readonly fold: FoldState = foldStart()
  private flight: Flight | undefined
  private readonly sequencer: Sequencer

  constructor(tape: Tape, model: Model, table: Readonly<{ [tool: string]: Handler }> = {}, policy: Policy = {}) {
    this.tape = tape
    this.model = model
    this.table = { ...TRAP_TABLE, ...table }
    this.read = readerOf(tape)
    this.scan = () => tape.scan()
    this.sequencer = sequencerOf(
      {
        read: this.read,
        scan: this.scan,
        state: () => this.state(),
        runnable: (chain) => this.runnable(chain),
        commit: (drafts, expect) => this.commit(drafts, expect),
        step: (view) => this.step(view),
      },
      policy,
    )
    // the tape activates: every committed write takes a look — by construction, never by a call someone remembers to make
    if (watchable(tape)) tape.watch(() => void this.drain())
  }

  // --- the spine and the architectural state ---------------------------------

  /** The spine as it stands plus the processor's own file — by reference:
   * the one write road, writeRegister, writes it. */
  state(): State {
    advanceFold(this.scan, this.read, this.fold)
    return { chain: chainOf(this.fold), registers: this.registers }
  }

  /** Has the spine work for a cycle: the untagged slice is non-empty, or
   * the tip owes the model a look (a result) or owes a pair (a trap).
   * A closed chain has nothing — its terminal is never a continuation. */
  runnable(chain: Chain): boolean {
    if (chain.status !== "open") return false
    if (queueSliceOf(this.read, chain.inputQueue).length > 0) return true
    const top = chain.tip === undefined ? undefined : this.read(chain.tip)
    if (top === undefined) return false
    if (top.body.kind === "result") return true
    return top.body.kind === "output" && top.body.completion.stop === "trap" && callsOf(top.body.completion).length > 0
  }

  /** A cycle in flight on this very tip — the endpoint's eye. */
  busy(chain: Chain): boolean {
    return this.flight !== undefined && this.flight.tip === chain.tip
  }

  // --- the arbiter -----------------------------------------------------------

  /** THE ARBITER: a commit expecting a tip (or its absence) stands only if
   * the spine still stands there (CAS; the loser re-reads); every edge points at what is
   * written — in the tape or earlier in this very batch. The tape assigns
   * the identities; the blocks come back in order. */
  commit(drafts: readonly Draft[], expect?: Readonly<{ tip: Hash | undefined }>): readonly Block[] {
    advanceFold(this.scan, this.read, this.fold)
    if (expect !== undefined && expect.tip !== this.fold.tip) {
      throw new WriteConflict(`the tip is ${this.fold.tip ?? "absent"}, the commit expected ${expect.tip ?? "none"}`)
    }
    const batch = new Set<string>()
    const committed: Block[] = []
    for (const draft of drafts) {
      for (const edge of tapeEdges(draft)) {
        if (!batch.has(edge as string) && this.read(edge) === undefined) throw new Error(`commit: ${edge} is not written — an edge points only at what is written, in the tape or earlier in this very commit`)
      }
      const id = this.tape.append(encodeDraft(draft))
      batch.add(id as string)
      const block = this.read(id)
      if (block === undefined) throw new Error(`commit: ${id} does not read back as a record`)
      committed.push(block)
    }
    advanceFold(this.scan, this.read, this.fold)
    return committed
  }

  // --- the cycle -------------------------------------------------------------

  /** THE STEP: compile → complete → pair → writes, over the one operand —
   * the complete configuration. It chooses nothing. */
  async step(view: Configuration): Promise<void> {
    const { chain, registers, tag, selected } = view
    if (chain.status !== "open") return
    const flight: Flight = { tip: chain.tip, controller: new AbortController() }
    this.flight = flight
    try {
      // recovery: a call the machine stopped before answering takes the processor's own diagnosis — the pair law is total
      const owed = unansweredTrap(this.read, chain)
      if (owed !== undefined) {
        let lead = chain.tip as Hash
        for (let at = owed.answered; at < owed.answered + owed.outstanding.length; at += 1) {
          const fault = faultOf("call_unanswered", {
            tool: (owed.outstanding[at - owed.answered] as Call).tool,
            hint: "the machine stopped before this call was answered; whatever it did before the stop stands on the tape — issue the call again if it still matters",
          })
          lead = this.retire(owed.output.id, at, lead, fault, registers, flight)
        }
        return
      }

      // compile → complete
      const context = compile(this.read, chain, registers, selected)
      let completion: Completion
      try {
        completion = await this.model.complete(context, flight.controller.signal)
      } catch (error) {
        if (flight.controller.signal.aborted) throw new TurnAborted(messageOf(error))
        throw error
      }

      // commit: the output wears the tag, stands on the tip, draws its slice when settled
      const content = admit(this.read, this.scan, completion.content)
      const settled = completion.stop === "halt" || completion.stop === "trap"
      const consumed = settled ? queueSliceOf(this.read, chain.inputQueue, tag) : []
      const output = draftOf(
        {
          kind: "output",
          completion: {
            stop: completion.stop,
            content,
            ...(completion.call === undefined ? {} : { call: completion.call }),
            ...(completion.calls === undefined ? {} : { calls: completion.calls }),
          },
          ...(tag === undefined ? {} : { spawn: tag }),
        },
        "model",
        ...(chain.tip === undefined ? [] : [chain.tip]),
        ...consumed,
      )
      const [spoken] = this.commit([output], { tip: chain.tip })
      const call = (spoken as Block).id
      flight.tip = call
      if (completion.stop !== "trap") return

      // the trap: the bundle's handlers run read-only, overlapping; the pairs retire in issue order
      const calls = callsOf(completion)
      const callable = Object.keys(this.table).filter((name) => registers.tools === undefined || registers.tools.includes(name))
      const outcomes = await Promise.all(calls.map((held, at) => this.service(held, at, call, registers, callable, flight.controller.signal)))
      let lead = call
      for (const [at, outcome] of outcomes.entries()) lead = this.retire(call, at, lead, outcome, registers, flight)
    } finally {
      if (this.flight === flight) this.flight = undefined
    }
  }

  /** One call's service: the table under the mask, the trap frame, the
   * turn's signal. A handler that throws pairs with a fault — the
   * operator's cut named as such; the pair law never leaks. */
  private async service(call: Call, at: number, output: Hash, registers: Registers, callable: readonly string[], signal: AbortSignal): Promise<HandlerOutcome> {
    const handler = callable.includes(call.tool) ? this.table[call.tool] : undefined
    if (handler === undefined) return faultOf("tool_not_callable", { tool: call.tool, callable })
    try {
      return await handler({ read: this.read, scan: this.scan, registers, callable, args: call.args, call: output, at, signal })
    } catch (error) {
      return signal.aborted
        ? faultOf("turn_interrupted", { tool: call.tool, observed: messageOf(error).slice(0, 200), hint: "the operator cut this turn while the call ran; what it did before the cut stands on the tape" })
        : faultOf("handler_failed", { tool: call.tool, observed: messageOf(error).slice(0, 200) })
    }
  }

  /** One pair retires: the result on the lead, and BEHIND it — in the
   * same commit — the records the handler appends (the pair is the trap's
   * answer; what the handler appends follows it: an input it appends wakes
   * the machine after the pair, and a value it stores is named by address,
   * never by a typed edge); then its register writes into the
   * configuration's file. Returns the new lead. */
  private retire(call: Hash, at: number, lead: Hash, outcome: HandlerOutcome, registers: Registers, flight: Flight): Hash {
    const result = resultOf(call, outcome.content, { at, lead })
    const [committed] = this.commit([result, ...(outcome.appends ?? [])], { tip: lead })
    for (const write of outcome.writes ?? []) writeRegister(registers, write)
    const id = (committed as Block).id
    flight.tip = id
    return id
  }

  // --- the wires -------------------------------------------------------------

  /** The operator's wire, to the cycle in flight: the completion aborts (its
   * late commit loses the arbiter race), a running handler hears the signal. */
  interrupt(): void {
    this.flight?.controller.abort()
  }

  /** The loop, until idle. */
  drain(): Promise<void> {
    return this.sequencer.drain()
  }
}
