import type { Hash } from "../tape/hash.ts"
import type { Tape } from "../tape/tape.ts"
import type { Block, Content, Draft, HeadId } from "../tape/block.ts"
import { decodeBlock, draftOf, encodeDraft, pairOf } from "../tape/block.ts"
import type { BlockReader, HeadState } from "./fold.ts"
import { foldHead, listHeads, readerOf, unansweredTrap } from "./fold.ts"
import { compile } from "./compile.ts"
import type { Handler } from "./instructions.ts"
import { closeDrafts, TRAP_TABLE } from "./instructions.ts"
import type { Model } from "../model/model.ts"

/**
 * The machine (§5–§7): the one subject. It feeds inputs to heads, picks the
 * head for a cycle, draws the trace through the model, and appends — the
 * step is the one appender within a cycle; ports are the only other writers
 * (§12.4). THE TAPE ACTIVATES: committing a write activates the heads it
 * touched; a hand-written wake does not exist (§12.5).
 */

export class AdvanceRace extends Error {
  constructor(head: HeadId) {
    super(`advance race on ${head} — the arbiter chose another writer; re-read the tape`)
  }
}

export class Machine {
  private readonly tape: Tape
  private readonly model: Model
  private readonly table: Readonly<{ [tool: string]: Handler }>
  readonly read: BlockReader
  /** Caches — erasable by law (§12.2): the fold is the truth. */
  private states = new Map<HeadId, HeadState>()
  private running = false

  constructor(tape: Tape, model: Model, table: Readonly<{ [tool: string]: Handler }> = TRAP_TABLE) {
    this.tape = tape
    this.model = model
    this.table = table
    this.read = readerOf(tape)
    this.recover()
  }

  /** The fold, cached; the cache is a snapshot the refold law governs. */
  headOf(head: HeadId): HeadState | undefined {
    const held = this.states.get(head)
    if (held !== undefined) return held
    const folded = foldHead(this.tape, this.read, head)
    if (folded !== undefined) this.states.set(head, folded)
    return folded
  }

  heads(): readonly HeadId[] {
    return listHeads(this.tape, this.read)
  }

  /** Erase every materialization; the next look refolds from the tape. */
  dropCaches(): void {
    this.states = new Map()
  }

  /**
   * The commit gate — the write arbiter (§5): a trace-extending draft must
   * stand on the head's current tip (CAS by content address; ABA is
   * unrepresentable). Committing activates every head it touched.
   */
  commit(drafts: readonly Draft[], expect?: Readonly<{ head: HeadId; tip: Hash }>): readonly Block[] {
    if (expect !== undefined) {
      const current = this.headOf(expect.head)
      if (current !== undefined && current.tip !== expect.tip) throw new AdvanceRace(expect.head)
    }
    const landed: Block[] = []
    for (const draft of drafts) {
      const bytes = encodeDraft(draft)
      const id = this.tape.append(bytes)
      const block = decodeBlock(id, bytes)
      if (block === undefined) throw new Error("machine: the one serializer produced an unreadable record")
      landed.push(block)
      // THE TAPE ACTIVATES (§12.5): no hand-written wake — the write moved
      // the fold, and the loop's next round derives who owes from it
      this.states.delete(draft.head)
    }
    return landed
  }

  /** The §3 pairing law's one road: compose the result through the one
   * parent rule (the call rides first, so parents[0] extends the trace with
   * no second rule) and commit it — the step, recovery and every close
   * share this composer and this committer. */
  private pairTrap(
    output: Block,
    content: Content,
    appends: readonly Draft[] = [],
    expect?: Readonly<{ head: HeadId; tip: Hash }>,
  ): readonly Block[] {
    return this.commit([pairOf(output.head, output.id, content), ...appends], expect)
  }

  /** Recovery (§3 pairing law): every started call gets exactly one result —
   * read forward off the tape after any interruption. */
  private recover(): void {
    // a waiting trap is not a crash: some callee's boot edge names it —
    // the graph is the account record, no bookkeeping to consult
    const awaited = new Set<string>()
    for (const hash of this.tape.scan()) {
      const block = this.read(hash)
      if (block?.body.kind === "boot" && block.parents[0] !== undefined) awaited.add(block.parents[0] as string)
    }
    for (const head of this.heads()) {
      const state = this.headOf(head)
      if (state === undefined) continue
      // the pairing law is total — a closed trace heals too (a crash between
      // a close and its pair, before the close composer went atomic)
      const dangling = unansweredTrap(this.read, state)
      if (dangling === undefined) continue
      if (awaited.has(dangling.id as string)) continue // lawfully waiting — its pair comes from the callee
      this.pairTrap(dangling, [
        {
          kind: "json",
          value: {
            fault: "machine_restarted",
            hint: "the machine restarted before this call settled; verify any external effect before repeating",
          },
        },
      ])
    }
  }

  /** The world's close road (§8): the same atomic pair the machine's own
   * gesture leaves, composed by the one composer, wearing world provenance. */
  closeHead(head: HeadId): void {
    const state = this.headOf(head)
    if (state === undefined || state.status !== "open") return
    this.commit(closeDrafts(head, state.tip, "world"), { head, tip: state.tip })
  }

  /** The debt (§6): queued inputs, or a trap result the model has not yet
   * answered — a continuation is owed until a halt ends the turn. The one
   * spelling: the loop and every door read busyness through here. */
  owes(state: HeadState): boolean {
    const tip = this.read(state.tip)
    // a lawfully waiting trap freezes the edge: the head owes nothing IT
    // can act on — its debt is the callee's; inputs queue and keep
    if (tip?.body.kind === "output" && tip.body.completion.stop === "trap") return false
    if (state.inputQueue.length > 0) return true
    return tip?.body.kind === "result"
  }

  /** One cycle of one head (§4): compile → complete → append; on a trap the
   * handler runs read-only and the step appends its result and drafts. */
  private async step(head: HeadId): Promise<void> {
    const state = this.headOf(head)
    if (state === undefined || state.status !== "open") return
    if (!this.owes(state)) return
    const context = compile(this.read, state)
    const completion = await this.model.complete(context, {})
    // §4: watchdog and policy are faults, not halts — a faulted turn does
    // NOT consume the queue; the debt stays owed and readable
    const settled = completion.stop === "halt" || completion.stop === "trap"
    const consumed = settled ? state.inputQueue : []
    const outputDraft = draftOf(head, { kind: "output", completion }, "model", state.tip, ...consumed)
    const [output] = this.commit([outputDraft], { head, tip: state.tip })
    if (completion.stop !== "trap" || output === undefined) return
    if (completion.call === undefined) {
      // a malformed trap pairs immediately: the pairing law is total, and
      // the fault teaches the shape at the point of failure
      this.pairTrap(
        output,
        [{ kind: "json", value: { fault: "call_missing", hint: "a trap names its instruction: complete with call { tool, args }" } }],
        [],
        { head, tip: output.id },
      )
      return
    }

    const handler = this.table[completion.call.tool]
    const after = this.headOf(head)
    if (after === undefined) return
    let content: Content
    let appends: readonly Draft[] = []
    let outcome: Awaited<ReturnType<Handler>> | undefined
    const callable = Object.keys(this.table).filter(
      (name) => after.config.tools === undefined || after.config.tools.includes(name),
    )
    if (handler === undefined) {
      content = [{ kind: "json", value: { fault: "tool_unknown", tool: completion.call.tool, callable } }]
    } else if (after.config.tools !== undefined && !after.config.tools.includes(completion.call.tool)) {
      content = [{ kind: "json", value: { fault: "tool_masked", tool: completion.call.tool, callable } }]
    } else {
      try {
        outcome = await handler({
          read: this.read,
          self: head,
          state: after,
          headOf: (other) => this.headOf(other),
          args: completion.call.args,
        })
        content = outcome.content
        appends = outcome.appends ?? []
      } catch (error) {
        content = [{ kind: "json", value: { fault: "tool_failed", detail: String(error) } }]
      }
    }
    if (outcome !== undefined && outcome.defer === true) {
      // the pairing is deferred (§6 monitor-wait): land the callee's
      // records and freeze — the debt program answers this very call at
      // the callee's close
      this.commit(appends, { head, tip: output.id })
      return
    }
    this.pairTrap(output, content, appends, { head, tip: output.id })
  }

  /** The loop (§6): policy. The served set is a DERIVATION — each round
   * refolds who owes (open ∧ owes) in tape order and steps every member
   * once; no worklist exists, so power-on resumption and every wake are
   * facts the round reads, never state anyone maintains. Rounds are fair
   * by construction: no head starves while another settles a long queue.
   * The step never chooses; the chooser never steps. */
  async settle(): Promise<void> {
    if (this.running) return
    this.running = true
    try {
      for (;;) {
        const round = this.heads().filter((head) => {
          const state = this.headOf(head)
          return state !== undefined && state.status === "open" && this.owes(state)
        })
        if (round.length === 0) return
        for (const head of round) await this.step(head)
      }
    } finally {
      this.running = false
    }
  }
}
