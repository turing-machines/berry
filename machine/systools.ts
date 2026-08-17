import type { JsonValue } from "../core/json.ts"
import { isJsonObject } from "../core/json.ts"
import type { Fault } from "../core/fault.ts"
import { fault } from "../core/fault.ts"
import type { BlockId } from "../core/codec.ts"
import type { Block } from "../core/block.ts"
import { Block as BlockClass, machineProvenance, MESSAGE_TYPE, sendProvenance } from "../core/block.ts"
import type { HeadName, StoreKey, ToolName } from "../core/names.ts"
import { headNameFrom, mintedHeadName } from "../core/names.ts"
import { HEAD_CLOSED, HEAD_UNKNOWN } from "../core/head.ts"
import type { ToolCall, ToolTargets } from "../core/message.ts"
import type { BlockReader, StoreView } from "../core/store.ts"
import {
  CHECKPOINT_OP,
  classifyKey,
  CONTEXT_KEY,
  decodeToolDescriptor,
  encodeStoreCheckpoint,
  foldStoreView,
  HEAD_NOTE_KEY,
  inCanonicalKeyOrder,
  STORE_CHECKPOINT_KEY,
  SYS_LOAD,
  SYS_STORE,
  WINDOW_AFTER_KEY,
} from "../core/store.ts"
import type { HeadChange } from "../core/store-model.ts"
import type { RecordStore } from "../ports/record-store.ts"
import { Head } from "./head.ts"
import { successFieldOf, SYS_CLOSE, SYS_RUN, SYS_SEND } from "./systool-table.ts"
import { readKeyInput } from "./admission.ts"
import { BRANCH_OP, closeWithTerminals, closureDelivery, headNoteOf, callerAddressed } from "./unfinished.ts"

/**
 * Systool handlers (§15): each turns one admitted call into the exact
 * success field its contract names, plus the store changes that commit
 * atomically with the result (§14.15: internal store changes commit with
 * their exact result, so neither repeats alone). Handlers consume the
 * pins and never re-resolve (§15.2).
 */
export type HandlerContext = Readonly<{
  call: Block
  message: ToolCall & Readonly<{ targets: ToolTargets }>
  ownHead: HeadName
  records: RecordStore
  /** The Step's own view reader — pending blocks of this very batch
   * included, so an ack can state the nature of a target that has not
   * committed yet (§15.9). */
  block: (id: BlockId) => Block | undefined
  /** §11.4: a Step abort cancels only that Step's wait — a handler's pipe
   * wait listens here; drains and processes never do. */
  signal: AbortSignal
  /** §14.11: the store as it stands at dispatch — the callee's clears
   * derive from it; block pins never re-resolve (§8.2). */
  store: () => StoreView
  /** §6.7: a Head owning an active persistent ProcessSession cannot
   * close — the ephemeral registry answers here (§20). */
  hasActiveProcess: (head: HeadName) => boolean
  /** §7.5 THE ASKED ANSWER RETURNS: the heads whose reply-awaiting ask
   * this head has not yet answered (the pass's own derivation) — a
   * sys_send to one of them IS the answer and defaults one-way. */
  owed: ReadonlySet<string>
}>

export type HandlerOutcome =
  | Readonly<{
      value: JsonValue
      extraBlocks?: readonly Block[]
      headChanges?: readonly HeadChange[]
      /** A sys_close of the executing Head commits its own success there (§6.7). */
      closeSelf?: boolean
    }>
  /** §15.6/§15.8: an effect that may have happened settles indeterminate —
   * a structured fault, no state postcondition (§14.9). */
  | Readonly<{ indeterminate: Fault }>

export type SystoolHandler = (ctx: HandlerContext) => Promise<HandlerOutcome>

/** The one rendering of a HandlerOutcome as a result payload (§14.9) —
 * dispatch and recovery share it, so a resumed call and a fresh one can
 * never settle in different shapes. The stored result is the exact
 * success field and nothing else (§15.9), and the field's NAME comes
 * from the tool's contract — a handler answering another field is
 * unrepresentable, not checked. Every ack nature derives at projection
 * from the pins, never as a stored copy (§17.6). */
export const settledPayload = (call: BlockId, tool: ToolName, outcome: HandlerOutcome): JsonValue => {
  if ("indeterminate" in outcome) {
    return { role: "tool_result", call, status: "indeterminate", fault: outcome.indeterminate as unknown as JsonValue }
  }
  const field = successFieldOf(tool)
  if (field === undefined) throw fault("systool_contract_violated", { tool, expected: "a contracted systool" })
  return { role: "tool_result", call, status: "ok", [field]: outcome.value }
}

export const requirePin = (targets: ToolTargets, field: string): BlockId => {
  const pin = targets[field]
  if (pin === undefined) throw fault("pin_missing", { field })
  return pin
}

/** One machine-authored sys_store call/result pair, admitted under the
 * same contracts as every later store (§13.4, §19.2 — no second
 * mechanism). Chains first-parent from `tip`; returns the new tip. */
export const machineStorePair = (
  tip: BlockId,
  op: string,
  input: JsonValue,
  targets: ToolTargets,
  store: JsonValue,
): Readonly<{ call: Block; result: Block; tip: BlockId }> => {
  const call = BlockClass.create({
    type: MESSAGE_TYPE,
    payload: { role: "tool_call", tool: SYS_STORE, input, targets },
    provenance: machineProvenance(op),
    parents: [tip, ...Object.values(targets)],
  })
  const result = BlockClass.create({
    type: MESSAGE_TYPE,
    payload: { role: "tool_result", call: call.id, status: "ok", store },
    provenance: machineProvenance(op),
    parents: [call.id, ...Object.values(targets)],
  })
  return { call, result, tip: result.id }
}

/**
 * §8.4: THE ONE CHECKPOINT MINTER — one machine pair whose content
 * block carries the complete folded view at `tip`, entries in key
 * order (deterministic: one view, one id). `read` must cover the
 * committed chain; `locals` covers blocks minted this frame. The pair
 * wears CHECKPOINT_OP so projection can refuse it a seat in any
 * window; the fold terminates at it; refold equality is the witness.
 */
export const storeCheckpointBlocks = (read: BlockReader, tip: BlockId, locals: readonly Block[] = []): Readonly<{ blocks: readonly Block[]; tip: BlockId }> => {
  const local = new Map<string, Block>(locals.map((one) => [one.id as string, one]))
  const reader: BlockReader = (id) => local.get(id as string) ?? read(id)
  const view = foldStoreView(reader, tip)
  const content = BlockClass.create({
    type: MESSAGE_TYPE,
    payload: { role: "system", parts: [{ kind: "json", value: encodeStoreCheckpoint(view) }] },
    provenance: machineProvenance(CHECKPOINT_OP),
    parents: [],
  })
  const pair = machineStorePair(
    tip,
    CHECKPOINT_OP,
    { key: STORE_CHECKPOINT_KEY as string, value: content.id as string },
    { block: content.id },
    { key: STORE_CHECKPOINT_KEY as string, block: content.id },
  )
  return { blocks: [content, pair.call, pair.result], tip: pair.tip }
}

/**
 * §9.2/§13.3: THE ONE PROMPT MINTER — a head's standing prompt is ONE
 * `context` declaration: a message block whose ordered parts pin the
 * standing content, the pins its parents, so a closure carries the
 * whole prompt and projection reads the list in its declared order.
 */
export const contextDeclaration = (pins: readonly BlockId[]): Block =>
  BlockClass.create({
    type: MESSAGE_TYPE,
    payload: { role: "system", parts: pins.map((pin) => ({ kind: "block", block: pin })) },
    provenance: machineProvenance(BRANCH_OP),
    parents: [...pins],
  })

/**
 * §13.3/§14.11: the one declaration+boundary tail every branch setup ends
 * with — machine-authored pairs land the composed `context`
 * declaration (shadowing the inherited one, so THE SYSTEM REGION IS A BIRTH
 * STATEMENT with no sweep at all), let the caller add its own note
 * pairs, then set `window/after` past everything so the setup never
 * enters Window. Per-law differences (the callee's mirror clears, the
 * spawn note) stay at the call sites.
 */
export const branchTail = (
  tip: BlockId,
  declaration: Block,
  note?: (ops: Readonly<{ store: (input: JsonValue, targets: ToolTargets, record: JsonValue) => void; mint: (block: Block) => void }>) => void,
  /** Blocks the declaration PINS (§5.4: a parent exists earlier in
   * the same topologically ordered commit) — the spawn note rides
   * here, minted before the declaration that names it. */
  before: readonly Block[] = [],
  /** §8.4: a reader covering the committed chain beneath `tip` lays a
   * fold checkpoint at the end of the setup — before the boundary, so
   * a birth checkpoint never enters any window. A long-lived head
   * (sys_run, boot) is born checkpointed; the ephemeral callee passes
   * nothing and rides the in-process memo alone. */
  checkpoint?: BlockReader,
): Readonly<{ blocks: readonly Block[]; tip: BlockId }> => {
  const blocks: Block[] = [...before]
  let cursor = tip
  const store = (input: JsonValue, targets: ToolTargets, record: JsonValue): void => {
    const pair = machineStorePair(cursor, BRANCH_OP, input, targets, record)
    blocks.push(pair.call, pair.result)
    cursor = pair.tip
  }
  const mint = (block: Block): void => {
    blocks.push(block)
  }
  mint(declaration)
  store({ key: CONTEXT_KEY, value: declaration.id }, { block: declaration.id }, { key: CONTEXT_KEY, block: declaration.id })
  note?.({ store, mint })
  if (checkpoint !== undefined) {
    const laid = storeCheckpointBlocks(checkpoint, cursor, blocks)
    blocks.push(...laid.blocks)
    cursor = laid.tip
  }
  const boundary = cursor
  store({ key: WINDOW_AFTER_KEY, value: boundary }, { block: boundary }, { key: WINDOW_AFTER_KEY, block: boundary })
  return { blocks, tip: cursor }
}

const freshHead = async (records: RecordStore, name: HeadName) => {
  const state = (await records.snapshot()).head(name)
  if (state === undefined) throw fault(HEAD_UNKNOWN, { head: name })
  return state
}

/** §14.11 COMPLETED for the spawn road: the child inherits the store
 * AS IT STANDS AT DISPATCH. The branch bases on the call block, and a
 * barrier earlier in the same output has its result only on the
 * caller's continuation — invisible to the child's fold — so the
 * taught sandwich (store → run → restore, the head patterns) once
 * delivered nothing: a live dial's `model/config` never reached the
 * call head and the callee stepped on the caller's model. The
 * differing entries re-store on the child's own segment, gated on the
 * difference itself (self-verifying: an entry the child's fold
 * already speaks is never copied); the keys the branch setup itself
 * owns stay its own. */
const SETUP_OWNED_KEYS: ReadonlySet<string> = new Set([CONTEXT_KEY as string, HEAD_NOTE_KEY as string, WINDOW_AFTER_KEY as string])

export const dispatchCarries = (
  live: StoreView,
  read: (id: BlockId) => Block | undefined,
  base: BlockId,
): readonly Readonly<{ key: StoreKey; block: BlockId | null }>[] => {
  const inherited = foldStoreView(read, base)
  const carries: Readonly<{ key: StoreKey; block: BlockId | null }>[] = []
  for (const entry of inCanonicalKeyOrder(live)) {
    if (SETUP_OWNED_KEYS.has(entry.key as string)) continue
    if (inherited.get(entry.key)?.block !== entry.block) carries.push({ key: entry.key, block: entry.block })
  }
  for (const entry of inCanonicalKeyOrder(inherited)) {
    if (SETUP_OWNED_KEYS.has(entry.key as string)) continue
    if (!live.has(entry.key)) carries.push({ key: entry.key, block: null })
  }
  return carries
}

/** §13.3/§14.11: THE MIRROR CLEAR — a branch never inherits a tool
 * whose implementation is its own entry: a spawned head that sees
 * itself in its own tool table calls itself (a live run head burned
 * its first pass exactly so). One reading by BODY for both branch
 * roads; the callee's invoked-name clear is this law's special case
 * (the invoked tool's body IS the entry by construction), and an
 * alias twin under another name clears with it. */
export const mirrorToolKeys = (
  store: StoreView,
  read: (id: BlockId) => Block | undefined,
  entry: BlockId,
): readonly StoreKey[] => {
  const keys: StoreKey[] = []
  for (const inherited of inCanonicalKeyOrder(store)) {
    if (classifyKey(inherited.key).kind !== "tool") continue
    const block = read(inherited.block)
    if (block === undefined) continue
    try {
      if (decodeToolDescriptor(block).body === entry) keys.push(inherited.key)
    } catch {
      // a dial or malformed entry mirrors nothing
    }
  }
  return keys
}

/** §13.3: sys_run branch setup — the shared tail plus the spawn note
 * stating both names, the lifecycle and its ending law at the point of
 * use. The note is a minted content block like any other standing
 * content (§8.1: an entry is a block), and it IS the link the closure
 * delivers along — clearing it is unlink. The note carries NO standing
 * reply road: an answer road is a property of an ASK, and the one
 * statement of it rides each reply-awaiting delivery (§7.5) — a static
 * `reply → caller` here was a second rendering of that concept, wrong
 * for every head whose asks arrive from elsewhere, and a voice line
 * obeyed it over its own law, reporting the caller's words to its
 * caller as "The user said: …". Default is
 * ONE-SHOT: the first settled call-free pass is the ending, performed
 * by the machine (three live lines ended with a finished report asleep
 * in an open head); `wait: true` declares the waiting rest,
 * whose ending stays the model's own ONE pass — final words AND
 * sys_close together, because words alone are sleep, and a sleeping
 * head gets no next step. */
export const runSetup = (
  read: BlockReader,
  callId: BlockId,
  declared: readonly BlockId[],
  name: HeadName,
  caller: HeadName,
  clears: readonly StoreKey[],
  wait: boolean,
  carries: readonly Readonly<{ key: StoreKey; block: BlockId | null }>[] = [],
): Readonly<{ blocks: readonly Block[]; tip: BlockId }> => {
  const note = BlockClass.create({
    type: MESSAGE_TYPE,
    payload: {
      role: "system",
      parts: [
        {
          kind: "json",
          value: {
            head: name,
            caller,
            ...(wait ? { wait: true } : {}),
            ending: wait
              ? "your rest is WAIT: you stay open between turns; when your service is DONE, your ending is ONE pass — the final words AND the sys_close of your own head together, because words alone put this head to sleep instead of ending it. Nobody awaits a waiting head's ending: the close is quiet (the record keeps your trajectory), so anything the caller must LEARN you send with sys_send before closing"
              : "your rest is RETURN: your first settled pass WITHOUT tool calls IS your ending — the machine closes this head then, and the closure returns that pass's words to the caller; a pass WITH calls continues the work, so work through calls and let your final words end you",
          },
        },
      ],
    },
    provenance: machineProvenance(BRANCH_OP),
    parents: [],
  })
  // §13.3 THE SYSTEM REGION IS A BIRTH STATEMENT: the head's declaration =
  // the birth's ordered references plus its note, the note last. It
  // SHADOWS the inherited `context`, so the region is
  // bare-by-construction: no sweep, one key.
  const declaration = contextDeclaration([...declared, note.id])
  return branchTail(callId, declaration, ({ store }) => {
    // §14.11 completed: dispatch-time store differences land first, so
    // the mirror clears below still win over any carried tool entry.
    for (const carried of carries) {
      if (carried.block === null) store({ key: carried.key, value: null }, {}, { key: carried.key, block: null })
      else store({ key: carried.key, value: carried.block }, { block: carried.block }, { key: carried.key, block: carried.block })
    }
    for (const key of clears) store({ key, value: null }, {}, { key, block: null }) // §13.3: the mirror clear
    store({ key: HEAD_NOTE_KEY, value: note.id }, { block: note.id }, { key: HEAD_NOTE_KEY, block: note.id })
  }, [note], read) // §8.4: a run-born head is long-lived — born checkpointed
}


export const SYSTOOL_HANDLERS: Readonly<{ [tool: string]: SystoolHandler }> = {
  /** §15.3: the exact content under the key — the pinned block as one
   * block part, the ID preserved and the payload never copied.
   * Admission resolved the pin (§8.2); the handler consumes it. */
  [SYS_LOAD]: async ({ message }) => {
    const pin = requirePin(message.targets, "block")
    return { value: [{ kind: "block", block: pin }] }
  },

  /** §8.3: the successful result stores the one canonical record —
   * `{ key, block }`, block null for the clear — and the fold reads
   * exactly this. The target's nature the ack must state (§15.9)
   * derives at projection from the stored pin, never as a stored copy
   * (§17.6). */
  [SYS_STORE]: async ({ call, message, records }) => {
    if (typeof message.input !== "object" || message.input === null || Array.isArray(message.input)) {
      throw fault("tool_input_invalid", { expected: "a JSON object" })
    }
    const input = message.input as Readonly<{ [k: string]: JsonValue }>
    const read = readKeyInput(input["key"] ?? null, "$.key")
    if ("block" in read) throw fault("key_invalid", { path: "$.key", observed: "a block id" })
    const pin = message.targets["block"]
    if (pin === undefined) {
      return { value: { key: read.key, block: null } } // the clear (§8.3)
    }
    // §9.4 at the write: an off-path boundary faults every later
    // projection BEFORE generation — a wedge no gesture can repair, so
    // the write refuses instead of the pass.
    if (classifyKey(read.key).kind === "window-after") {
      const at = await records.snapshot()
      let cursor = call.parents[0]
      while (cursor !== undefined && cursor !== pin) {
        cursor = at.block(cursor)?.parents[0]
      }
      if (cursor === undefined) {
        throw fault("window_after_off_path", {
          boundary: pin,
          expected: "a block on this head's own first-parent path (§9.4)",
          hint: "the boundary must stand on your own trajectory — link a block of your own as value; value: null clears the boundary",
        })
      }
    }
    return { value: { key: read.key, block: pin } }
  },

  /** §13.3/§15.5: branch setup and result commit atomically; creation
   * alone schedules nothing — a Head steps only for a debt (§10.13).
   * The entry's nature the ack must state (§15.9) derives at
   * projection from the call's pin (§17.6). */
  [SYS_RUN]: async ({ call, message, ownHead, block, store }) => {
    const input = message.input as Readonly<{ [k: string]: JsonValue }>
    const name =
      typeof input["name"] === "string" ? headNameFrom(input["name"]) : mintedHeadName("run", call.id) // §6.6
    const wait = input["wait"] === true || input["wait"] === "true" // §17 Priors 2: the spelled boolean reads
    const live = store()
    const carries = dispatchCarries(live, block, call.id)
    // §13.3: the admitted context0..N pins, in declaration order — the
    // head's WHOLE standing statement.
    const declared: BlockId[] = []
    for (let at = 0; ; at += 1) {
      const pin = message.targets[`context${at}`]
      if (pin === undefined) break
      declared.push(pin)
    }
    // §13.3/§14.11: every mirror tool clears, judged per declared pin —
    // a head that sees its own implementation in its table calls itself.
    const mirrors = [...new Set(declared.flatMap((pin) => mirrorToolKeys(live, block, pin)))]
    const setup = runSetup(block, call.id, declared, name, ownHead, mirrors, wait, carries)
    // §15.5: a pinned block delivers as the first input; task TEXT mints
    // its own user message — the model states the assignment inline and
    // the machine lands it, no pre-materialized block required.
    const extra: Block[] = [...setup.blocks]
    let firstInput = message.targets["input"]
    const text = input["input"]
    if (firstInput === undefined && typeof text === "string" && text.length > 0) {
      const task = BlockClass.create({
        type: MESSAGE_TYPE,
        payload: { role: "user", parts: [{ kind: "text", text }] },
        provenance: machineProvenance(BRANCH_OP),
        parents: [],
      })
      extra.push(task)
      firstInput = task.id
    }
    const create = Head.create(name, setup.tip, firstInput === undefined ? [] : [firstInput])
    return {
      value: name,
      extraBlocks: extra,
      headChanges: [create],
    }
  },

  /** §7.5: a successful send commits its source result and the target
   * enqueue atomically; an idle target becomes runnable. THE SENDER
   * RIDES THE DELIVERY: what enqueues is a machine-minted envelope
   * wearing the sending head and its declared reply intent in
   * provenance. reply defaults TRUE (§7.5 THE ASKED ANSWER RETURNS):
   * the receiver answers with its own sys_send, or the machine
   * delivers its resting words back — a forgotten opt-out costs one
   * harmless echo where a forgotten opt-in once cost a caller total
   * silence. The sent block's nature derives at projection (§15.9). */
  [SYS_SEND]: async ({ message, ownHead, records, block: reader, store, owed }) => {
    const input = message.input as Readonly<{ [k: string]: JsonValue }>
    // §7.5 THE ROLE IS AN ADDRESS: "caller" resolves through this
    // head's own spawn note before the debt check and the enqueue —
    // the ack states the resolved name, what the system will see.
    const to = headNameFrom(callerAddressed(typeof input["to"] === "string" ? input["to"] : "", headNoteOf(reader, store())))
    const block = requirePin(message.targets, "block")
    // §7.5 the ROLE decides the default: a send to a head whose ask
    // stands unanswered IS the answer — one-way, or a polite echo
    // chain nobody planned wakes the sender one more time (witnessed
    // live: an answer's default return slot cost a thank-you pass).
    // Any other send is an ask — an answer returns. The spelled
    // boolean reads (§17 Priors 2) and an explicit reply always wins:
    // reply true on an answer is a lawful counter-question.
    const answering = owed.has(to as string)
    const reply = input["reply"] === true || input["reply"] === "true" ? true : input["reply"] === false || input["reply"] === "false" ? false : !answering
    const target = await freshHead(records, to)
    const envelope = BlockClass.create({
      type: MESSAGE_TYPE,
      payload: { role: "user", parts: [{ kind: "block", block }] },
      provenance: sendProvenance(ownHead as string, reply),
      parents: [block],
    })
    const enqueue = new Head(target).enqueue([envelope.id])
    return {
      value: { head: to, block },
      extraBlocks: [envelope],
      headChanges: [enqueue],
    }
  },

  /** §6.7: close is one commit — the target's unfinished committed calls
   * terminalize there; a Head owning an active persistent ProcessSession
   * cannot close; a self-close commits its own success there while the
   * Step terminalizes only the others. The link delivery rides the same
   * commit: a spawned Head's death is never silent to its launcher. */
  [SYS_CLOSE]: async ({ call, message, ownHead, records, block, store, hasActiveProcess }) => {
    const input = message.input as Readonly<{ [k: string]: JsonValue }>
    const head = headNameFrom(typeof input["head"] === "string" ? input["head"] : "")
    if (hasActiveProcess(head)) {
      throw fault("head_has_active_process", { head, hint: "stop the process first (sys_stop), then close" })
    }
    if (head === ownHead) {
      // §6.7: the LAST WORD starts at the closing call's own first
      // parent — the one delivery composer walks it past the pass's own
      // delivery wraps, machinery never the word; the note reads from the
      // LIVE dispatch view (§14.11), so a same-output unlink counts.
      const at = await records.snapshot()
      const lastWord = call.parents[0] as BlockId
      const delivery = closureDelivery(block, (name) => at.head(name), ownHead, lastWord, store())
      return {
        value: head,
        closeSelf: true,
        ...(delivery === undefined ? {} : { extraBlocks: delivery.blocks, headChanges: delivery.changes }),
      }
    }
    const target = await freshHead(records, head)
    const at = await records.snapshot()
    const closure = closeWithTerminals(
      (id) => at.block(id),
      (name) => at.head(name),
      target,
      { code: HEAD_CLOSED, detail: { head } },
    )
    return { value: head, extraBlocks: closure.blocks, headChanges: closure.changes }
  },
}
