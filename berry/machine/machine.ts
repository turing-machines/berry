import type { Hash } from "../tape/hash.ts"
import type { Tape } from "../tape/tape.ts"
import type { Block, Content, Draft, HeadId } from "../tape/block.ts"
import { decodeBlock, draftOf, encodeDraft } from "../tape/block.ts"
import type { BlockReader, HeadState } from "./fold.ts"
import { foldHead, listHeads, readerOf, unansweredTrap } from "./fold.ts"
import { compile } from "./compile.ts"
import type { Handler } from "./instructions.ts"
import { closeTrapDraft, TRAP_TABLE } from "./instructions.ts"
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
  private readonly active = new Set<HeadId>()
  private running = false

  constructor(tape: Tape, model: Model, table: Readonly<{ [tool: string]: Handler }> = TRAP_TABLE) {
    this.tape = tape
    this.model = model
    this.table = table
    this.read = readerOf(tape)
    this.recover()
    // power-on resumes every owed debt: the worklist is no second truth —
    // it re-derives from the fold, so a machine restarted over a tape with
    // queued inputs or an unanswered continuation picks its work back up
    // (§6: idle is DECLARED — a head with debt is never idle)
    for (const head of this.heads()) {
      const state = this.headOf(head)
      if (state !== undefined && state.status === "open" && this.owes(state)) this.active.add(head)
    }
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
      this.states.delete(draft.head) // the fold is the truth; the cache follows the tape
      this.active.add(draft.head) // THE TAPE ACTIVATES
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
    return this.commit([draftOf(output.head, { kind: "result", call: output.id, content }, "machine"), ...appends], expect)
  }

  /** Recovery (§3 pairing law): every started call gets exactly one result —
   * read forward off the tape after any interruption. */
  private recover(): void {
    for (const head of this.heads()) {
      const state = this.headOf(head)
      if (state === undefined || state.status !== "open") continue
      const dangling = unansweredTrap(this.read, state)
      if (dangling === undefined) continue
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

  /** The world's close road (§8): the same pair the machine's own gesture
   * leaves, composed by the one composer, wearing world provenance. */
  closeHead(head: HeadId): void {
    const state = this.headOf(head)
    if (state === undefined || state.status !== "open") return
    const [output] = this.commit([closeTrapDraft(head, state.tip, "world")], { head, tip: state.tip })
    if (output !== undefined) this.pairTrap(output, [{ kind: "json", value: { closed: head as string } }])
  }

  /** The debt (§6): queued inputs, or a trap result the model has not yet
   * answered — a continuation is owed until a halt ends the turn. The one
   * spelling: the loop and every door read busyness through here. */
  owes(state: HeadState): boolean {
    if (state.inputQueue.length > 0) return true
    return this.read(state.tip)?.body.kind === "result"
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
    const callable = Object.keys(this.table).filter(
      (name) => after.config.tools === undefined || after.config.tools.includes(name),
    )
    if (handler === undefined) {
      content = [{ kind: "json", value: { fault: "tool_unknown", tool: completion.call.tool, callable } }]
    } else if (after.config.tools !== undefined && !after.config.tools.includes(completion.call.tool)) {
      content = [{ kind: "json", value: { fault: "tool_masked", tool: completion.call.tool, callable } }]
    } else {
      try {
        const outcome = await handler({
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
    const landed = this.pairTrap(output, content, appends, { head, tip: output.id })
    // a foreign close lands as an unanswered trap on the target — the step
    // pairs it in the same breath (§3 pairing law), through the one composer
    for (const block of landed) {
      if (block.head !== head && block.body.kind === "output" && block.body.completion.stop === "trap") {
        this.pairTrap(block, [{ kind: "json", value: { closed: block.head as string } }])
      }
    }
  }

  /** The loop (§6): policy. Runs activated heads until the machine is quiet.
   * The step never chooses; the chooser never steps. */
  async settle(): Promise<void> {
    if (this.running) return
    this.running = true
    try {
      for (;;) {
        const next = [...this.active][0]
        if (next === undefined) return
        this.active.delete(next)
        const state = this.headOf(next)
        if (state === undefined || state.status !== "open" || !this.owes(state)) continue
        await this.step(next)
        this.active.add(next) // more debt may remain; the next look decides quietly
      }
    } finally {
      this.running = false
    }
  }
}
