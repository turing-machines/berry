import type { JsonValue } from "../core/json.ts"
import { isJsonObject } from "../core/json.ts"
import type { Fault } from "../core/fault.ts"
import { asFault, fault, isFault } from "../core/fault.ts"
import type { BlobId, BlockId, Bytes } from "../core/codec.ts"
import { blobIdFromText, blockIdFromText } from "../core/codec.ts"
import { MAX_MEDIA_TYPE } from "../core/blob.ts"
import { decodeBundle, rootsOf } from "../core/bundle.ts"
import { adapterProvenance, BLOB_TYPE, Block, machineProvenance, MESSAGE_TYPE } from "../core/block.ts"
import type { SignatureValue } from "../core/sign.ts"
import type { MapView } from "../core/store.ts"
import { classifyKey, foldMap, MODEL_CONFIG_KEY, readSettledStore, SYS_STORE } from "../core/store.ts"
import type { HeadName, MapKey } from "../core/names.ts"
import { headNameFrom, mintedHeadName, mapKeyFrom } from "../core/names.ts"
import { admitStoreWrite, checkProvider, readExecutionValue, readModelConfigValue } from "./admission.ts"
import { StepView } from "./step-view.ts"
import { mirrorToolKeys, runSetup } from "./systools.ts"
import { SYS_RUN } from "./systool-table.ts"
import { closeWithTerminals } from "./unfinished.ts"
import { Head } from "./head.ts"
import { fenceDelayMs } from "./fence.ts"
import { sleepUnlessAborted } from "./sleep.ts"
import { HEAD_FENCE_LOST } from "../core/store-model.ts"
import type { RecordSnapshot } from "../core/store-model.ts"
import type { RecordStore } from "../ports/record-store.ts"
import type { BlobStore } from "../ports/blob-store.ts"
import type { Redactor } from "../ports/log.ts"
import { redactJson } from "../ports/log.ts"
import { closureArrivalNote } from "../mmi/teachings.ts"

/**
 * Door-independent external ingress (§7.2, §5.6, §11.14): whichever
 * transport parses the bytes, the composition of blocks, the store
 * writes and the delivery run here — no adapter writes a store. Three
 * gestures: blob-first byte landing, closure landing with optional
 * delivery, the send composition that turns text, attachments and
 * page acts into the canonical message plus its graph, and the live
 * dialect's settled transcript — ASR's keyboard road.
 */
export type IngressDeps = Readonly<{
  records: RecordStore
  blobs: BlobStore
  /** §12.2/§18.2: the door's scrub — external input is redacted before
   * it becomes an immutable block; unwired, input lands as sent. */
  redact?: Redactor
  /** §7.1: the one delivery path — Machine's own send. */
  send: (to: HeadName, block: BlockId) => Promise<void>
}>

/** §12.2: the door's scrub — a page report larger than this refuses
 * rather than half-lands. */
const EVENT_CAP = 64 * 1024

/** One send carries at most this many attachments — a gallery, not a
 * transfer protocol; a closure moves any number of blocks as one. */
const ATTACHMENT_CAP = 16

const MAX_ATTACHMENT_NAME = 160

/** The one scrub of an attachment's declared name: control characters
 * drop, length caps — presentation metadata, never identity (§3.7). */
const scrubAttachmentName = (text: string): string =>
  [...text]
    .filter((c) => (c.codePointAt(0) ?? 0) >= 0x20)
    .join("")
    .slice(0, MAX_ATTACHMENT_NAME)

/** §3.7 provenance every HTTP-door block wears. */
const viaHttp = (name?: string): ReturnType<typeof adapterProvenance> =>
  adapterProvenance({ via: "http", ...(name === undefined ? {} : { name }) })

/**
 * §5.6/§7.1: the one composer of closure arrival evidence — whichever
 * door lands a closure with delivery composes the same parts: one JSON
 * part carrying the counts, the roots, the wiring the arrival brought
 * and the adoption teaching (mmi/teachings.ts), then the roots as block
 * parts (projection gives them kinds).
 */
const closureArrivalParts = (
  all: readonly Block[],
  fresh: readonly Block[],
  roots: readonly BlockId[],
  standing: MapView | undefined,
): JsonValue[] => {
  // §8.4 semantics over the arrival's own blocks: the one settled-record
  // reader, folded in closure order — later shadows earlier, null
  // removes — over the blocks the store had not seen. An entry is
  // trajectory-local and never takes effect from an import; the listing
  // names the evidence, never applies it. It lists ADOPTABLE wiring the
  // delivery head does not already hold: `window/after` never enters (a
  // position on its own trajectory, not wiring — re-emitting a foreign
  // boundary is refused at the write, §9.4), and a record whose wiring
  // already stands identically on the head is a no-op the note must not
  // invite — a re-imported twin of the local seed listed five standing
  // tools on a live tape. Wiring identity IS block identity (§8.1): an
  // entry is its block, and blocks are content-addressed, so a
  // re-recorded twin carries the same block id.
  const byId = new Map<string, Block>(all.map((block) => [block.id as string, block]))
  const decided = new Map<string, Readonly<{ key: MapKey; block: string; record: string }>>()
  for (const block of fresh) {
    const record = readSettledStore(block, (id) => byId.get(id))
    if (record === undefined) continue
    if (record.block === null) decided.delete(record.key as string)
    else {
      // §8: the record carries the resolved block — the one truth of
      // what the source wiring named. A key inside an imported record
      // does not travel (an entry never applies from an import), and a
      // live machine handed only a name hunted the filesystem and
      // rewrote a program the closure carried; the entry states the pin.
      decided.set(record.key as string, { key: record.key, block: record.block as string, record: block.id as string })
    }
  }
  const entries: JsonValue[] = []
  for (const entry of [...decided.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))) {
    if (classifyKey(entry.key).kind === "window-after") continue
    const held = standing?.get(entry.key)
    if (held !== undefined && (held.block as string) === entry.block) continue
    entries.push({ key: entry.key as string, block: entry.block, record: entry.record })
  }
  return [
    {
      kind: "json",
      value: {
        closure: { blocks: all.length, present: all.length - fresh.length, roots: [...roots] },
        ...(entries.length === 0 ? {} : { store: entries }),
        note: closureArrivalNote(entries.length > 0),
      },
    },
    ...roots.map((root) => ({ kind: "block", block: root }) as JsonValue),
  ]
}

/** §5.6: the delivery head's standing view — folded once, only when a
 * closure actually arrives. An unknown head filters nothing; delivery
 * answers that separately. */
const standingViewOf = (at: RecordSnapshot, head: HeadName): MapView | undefined => {
  const state = at.head(head)
  return state === undefined ? undefined : foldMap((id) => at.block(id), state.tip)
}

export type BlobIngress = Readonly<{
  blob: BlobId
  mediaType: string
  size: number
  closure?: Readonly<{ blocks: number; roots: readonly BlockId[] }>
}>

/** §5.9/§11.14: attachment byte ingress — bytes land blob-first and stay
 * unreferenced until a send references them. The answer states what the
 * machine now holds; bytes that decode as a closure bundle carry that
 * reading too — pure detection, nothing lands until the send. */
export const ingressBlob = async (deps: IngressDeps, bytes: Bytes, mediaType: string): Promise<BlobIngress> => {
  if (mediaType.length > MAX_MEDIA_TYPE) {
    throw fault("media_type_invalid", { cap: MAX_MEDIA_TYPE, observed: mediaType.length })
  }
  const blob = await deps.blobs.put(bytes)
  try {
    const bundle = decodeBundle(bytes)
    return { blob, mediaType, size: bytes.byteLength, closure: { blocks: bundle.blocks.length, roots: [...rootsOf(bundle.blocks)] } }
  } catch {
    return { blob, mediaType, size: bytes.byteLength } // not a closure — ordinary bytes
  }
}

export type ClosureIngress = Readonly<{
  roots: readonly BlockId[]
  delivered?: Readonly<{ head: HeadName; block: BlockId }>
  /** The landing stood; only the delivery failed — two facts, separated. */
  delivery?: Fault
}>

/**
 * §5.6/§10 the outward door: the origin fact a verified foreign delivery
 * lands in its arrival evidence — the signature value the sender's
 * machine minted and the composition's own label for the admitted key.
 * PRESENCE IS THE VERDICT: the door verified before admission, the
 * evidence wears the door's provenance, and the stored value stays
 * re-verifiable by the one §15 pure reader forever — a false "verified"
 * is unrepresentable, not discouraged. A hash proves integrity, not
 * real-world identity (§3.4): the label is the composition's word,
 * naming is content's business.
 */
export type ClosureOrigin = Readonly<{
  signature: SignatureValue
  peer?: string
}>

/**
 * §5.6/§5.9: bundle ingress — a closure lands as one blocks-only commit,
 * blob bytes durable first. Inert by law: no Head, no name, no scheduled
 * work; the commit carries only blocks the store has not seen (§5.3
 * makes re-admission idempotent, so the filter is log hygiene). A
 * delivery head asks for the arrival as its own evidence block (§7.1) —
 * the roots ride as parts, enqueued through the one ingress path.
 */
export const ingressClosure = async (
  deps: IngressDeps,
  bundle: ReturnType<typeof decodeBundle>,
  head?: HeadName,
  origin?: ClosureOrigin,
): Promise<ClosureIngress> => {
  const roots = rootsOf(bundle.blocks)
  const at = await deps.records.snapshot()
  const fresh = bundle.blocks.filter((block) => at.block(block.id) === undefined)
  let notice: Block | undefined
  if (head !== undefined) {
    const parts = closureArrivalParts(bundle.blocks, fresh, roots, standingViewOf(at, head))
    if (origin !== undefined && isJsonObject(parts[0]) && isJsonObject(parts[0]["value"])) {
      // §5.6: the origin fact rides IN the evidence — stated where the
      // model looks (§9.1), re-verifiable from the stored value alone.
      parts[0] = {
        ...parts[0],
        value: {
          ...parts[0]["value"],
          origin: {
            ...(origin.peer === undefined ? {} : { peer: origin.peer }),
            signature: { alg: origin.signature.alg, key: origin.signature.key, over: origin.signature.over, sig: origin.signature.sig },
          },
        },
      }
    }
    notice = Block.create({
      type: MESSAGE_TYPE,
      // §5.6/§7.1: the one arrival-evidence composer — the same parts a
      // send carrying a bundle attachment lands, never a second shape.
      // The provenance names the door the delivery came through (§3.4).
      payload: { role: "user", parts },
      provenance: origin === undefined ? viaHttp() : adapterProvenance({ via: "federation" }),
      parents: [...roots],
    })
  }
  for (const entry of bundle.blobs) await deps.blobs.put(entry.bytes) // §5.9
  await deps.records.commit({ blocks: notice === undefined ? fresh : [...fresh, notice], headChanges: [] })
  if (notice === undefined || head === undefined) return { roots: [...roots] }
  try {
    await deps.send(head, notice.id)
  } catch (error) {
    return { roots: [...roots], delivery: asFault(error, "delivery_refused") }
  }
  return { roots: [...roots], delivered: { head, block: notice.id } }
}

/** What one send composes beyond its message: attachment descriptors and
 * fresh closure blocks to commit first, inner bundle blob bytes to make
 * durable first (§5.9), and the exposed part ids that become parents
 * (§4.7). */
type SendComposition = Readonly<{
  payload: JsonValue
  blocks: readonly Block[]
  blobs: readonly Readonly<{ blob: BlobId; bytes: Bytes }>[]
  parents: readonly BlockId[]
  /** §12.6: a page act wears its own door mark in provenance —
   * machine-authored, so a page can never forge or shed it. */
  act?: "page"
}>

/** One declared attachment, read charitably but refused pointedly: the
 * upload's own answer supplies every field, so a defect is the caller's
 * drift and the refusal names the exact index and hint. */
const readAttachment = (
  entry: JsonValue,
  at: number,
): Readonly<{ blob: BlobId; mediaType: string; name?: string; size: number }> => {
  if (!isJsonObject(entry)) {
    throw fault("attachment_invalid", { at, expected: "{ blob, mediaType, size, name? }", observed: typeof entry })
  }
  const mediaType = entry["mediaType"]
  const size = entry["size"]
  const name = entry["name"]
  if (typeof mediaType !== "string" || mediaType.length === 0 || mediaType.length > MAX_MEDIA_TYPE) {
    throw fault("attachment_invalid", { at, expected: `mediaType: 1..${MAX_MEDIA_TYPE} chars`, observed: typeof mediaType })
  }
  if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0) {
    throw fault("attachment_invalid", { at, expected: "size: non-negative integer", observed: typeof size })
  }
  if (name !== undefined && typeof name !== "string") {
    throw fault("attachment_invalid", { at, expected: "name: string, or absent", observed: typeof name })
  }
  const scrubbed = name === undefined ? undefined : scrubAttachmentName(name)
  const blob = entry["blob"]
  let blobId: BlobId
  try {
    blobId = blobIdFromText(typeof blob === "string" ? blob : "")
  } catch {
    throw fault("attachment_invalid", {
      at,
      expected: "blob: a sha256:<64 hex> BlobId",
      observed: typeof blob === "string" ? blob.slice(0, 80) : typeof blob,
    })
  }
  return {
    blob: blobId,
    mediaType,
    size,
    ...(scrubbed === undefined || scrubbed.length === 0 ? {} : { name: scrubbed }),
  }
}

const readPageId = (text: string): BlockId | undefined => {
  try {
    return blockIdFromText(text)
  } catch {
    return undefined
  }
}

/**
 * The one reading of a send body (§7.2): `text` lands as one text part;
 * `attachments` land as pinned blob descriptors — bytes uploaded
 * blob-first, the declared name riding as descriptor provenance (§3.7);
 * an attachment whose bytes decode as a closure bundle is closure
 * ingress (§5.6) and the message itself is the arrival evidence — the
 * same one mechanism as the closure door, never a second; a page act
 * (§12.2) lands as one `user` message with one JSON part, and a page
 * fault rides the same door as `{ page, fault }`. Everything
 * refuses whole rather than half-lands: unknown bytes, a size the bytes
 * contradict, an oversized report — none enters the queue.
 */
const composeSend = async (deps: IngressDeps, body: JsonValue, head: HeadName): Promise<SendComposition> => {
  if (!isJsonObject(body)) {
    throw fault("send_invalid", { expected: "{ head?, text?, attachments? } | { head?, page, event }" })
  }
  if (body["page"] !== undefined) {
    const page = typeof body["page"] === "string" ? readPageId(body["page"]) : undefined
    const event = body["event"]
    const pageFault = body["fault"]
    // §12.2: exactly one of `event` (the page's report) and `fault`
    // (the frame's report of the page's death) rides an act.
    if (page === undefined || (event === undefined) === (pageFault === undefined)) {
      throw fault("page_act_invalid", { expected: "{ head?, page: sha256:<hex>, event } | { head?, page: sha256:<hex>, fault }" })
    }
    const at = await deps.records.snapshot()
    if (at.block(page) === undefined) {
      throw fault("page_act_invalid", { page, hint: "the page must name a committed source block" })
    }
    const report = event !== undefined ? event : pageFault
    if (JSON.stringify(report).length > EVENT_CAP) {
      throw fault("page_act_invalid", { cap: EVENT_CAP, hint: "the page's report exceeds the door's cap" })
    }
    const value: JsonValue = event !== undefined ? { page, event } : { page, fault: pageFault ?? null }
    // §12.6: the report DESCENDS from the block it came from — the door
    // adds the source as a parent edge, machine-authored ancestry the
    // page cannot forge; the payload stays exactly what the page said.
    return { payload: { role: "user", parts: [{ kind: "json", value }] }, blocks: [], blobs: [], parents: [page], act: "page" }
  }

  const text = typeof body["text"] === "string" ? body["text"] : ""
  const declared = body["attachments"]
  const parts: JsonValue[] = text.length === 0 ? [] : [{ kind: "text", text }]
  const blocks: Block[] = []
  const blobs: Readonly<{ blob: BlobId; bytes: Bytes }>[] = []
  const parents: BlockId[] = []

  if (declared !== undefined) {
    if (!Array.isArray(declared) || declared.length === 0 || declared.length > ATTACHMENT_CAP) {
      throw fault("attachment_invalid", {
        expected: `1..${ATTACHMENT_CAP} attachments`,
        observed: Array.isArray(declared) ? declared.length : typeof declared,
      })
    }
    const at = await deps.records.snapshot()
    const composed = new Set<string>()
    const admit = (block: Block): void => {
      if (composed.has(block.id)) return
      composed.add(block.id)
      blocks.push(block)
    }
    let standing: MapView | undefined
    let standingFolded = false
    const standingView = (): MapView | undefined => {
      if (!standingFolded) {
        standingFolded = true
        standing = standingViewOf(at, head)
      }
      return standing
    }
    for (const [index, entry] of declared.entries()) {
      const attachment = readAttachment(entry as JsonValue, index)
      const bytes = await deps.blobs.get(attachment.blob)
      if (bytes === undefined) {
        throw fault("attachment_unknown", { at: index, blob: attachment.blob, hint: "upload the bytes through POST /blob first" })
      }
      if (bytes.byteLength !== attachment.size) {
        // §3.7: the descriptor claims, the bytes decide.
        throw fault("blob_size_mismatch", { at: index, blob: attachment.blob, expected: bytes.byteLength, observed: attachment.size })
      }
      let bundle: ReturnType<typeof decodeBundle> | undefined
      try {
        bundle = decodeBundle(bytes)
      } catch {
        bundle = undefined // not a closure — ordinary media; the bytes decide, never a flag
      }
      if (bundle !== undefined) {
        // §5.6: closure ingress through the send door — content lands
        // inert, the message is the arrival evidence, one mechanism.
        const fresh = bundle.blocks.filter((block) => at.block(block.id) === undefined)
        for (const block of fresh) admit(block)
        blobs.push(...bundle.blobs)
        const roots = rootsOf(bundle.blocks)
        parts.push(...closureArrivalParts(bundle.blocks, fresh, roots, standingView()))
        parents.push(...roots)
        continue
      }
      const descriptor = Block.create({
        type: BLOB_TYPE,
        payload: { blob: attachment.blob, mediaType: attachment.mediaType, size: attachment.size },
        // §3.7: the name the bytes wore at the door rides as provenance —
        // presentation metadata readers surface, never identity.
        provenance: viaHttp(attachment.name),
        parents: [],
      })
      admit(descriptor)
      parts.push({ kind: "block", block: descriptor.id })
      parents.push(descriptor.id)
    }
  }

  if (parts.length === 0) {
    throw fault("send_invalid", {
      expected: "{ head?, text?, attachments? } | { head?, page, event }",
      hint: "a send carries text, attachments or both",
    })
  }
  return { payload: { role: "user", parts }, blocks, blobs, parents }
}

export type SendIngress = Readonly<{
  block: BlockId
  /** The message landed; only the delivery failed — two facts, separated. */
  delivery?: Fault
}>

/** §7.2: one external send — composed, scrubbed, committed with its
 * graph, then enqueued through the one delivery path. */
export const ingressSend = async (deps: IngressDeps, head: HeadName, body: JsonValue): Promise<SendIngress> => {
  const composed = await composeSend(deps, body, head)
  const block = Block.create({
    type: MESSAGE_TYPE,
    // §12.2/§18.2: scrubbed at the door — external input becomes an
    // immutable block only after the composition redactor walked it.
    payload: redactJson(deps.redact, composed.payload),
    // §12.6: a page act's provenance carries the door's own mark —
    // projection reads it to state the report's standing, and no page
    // payload can wear or shed it.
    provenance: composed.act === "page" ? adapterProvenance({ via: "http", act: "page" }) : viaHttp(),
    // §4.7: every exposed part id is a direct parent — descriptors and
    // closure roots attach here, so the message commits with its graph.
    parents: [...composed.parents],
  })
  // §5.9: blob bytes durable before the commit referencing them.
  for (const entry of composed.blobs) await deps.blobs.put(entry.bytes)
  await deps.records.commit({ blocks: [...composed.blocks, block], headChanges: [] })
  try {
    await deps.send(head, block.id)
  } catch (error) {
    return { block: block.id, delivery: asFault(error, "delivery_refused") }
  }
  return { block: block.id }
}

/** §7.2/§10.21: ASR is the keyboard. The live pump hands settled text
 * to ingress and owns no append path; provenance names the machine's
 * transcript projection while the same redactor and delivery road as
 * every external send remain the one boundary. */
export const ingressTranscript = async (deps: IngressDeps, head: HeadName, text: string): Promise<SendIngress> => {
  const payload: JsonValue = { role: "user", parts: [{ kind: "text", text }] }
  const block = Block.create({
    type: MESSAGE_TYPE,
    payload: redactJson(deps.redact, payload),
    provenance: machineProvenance("transcript"),
    parents: [],
  })
  await deps.records.commit({ blocks: [block], headChanges: [] })
  try {
    await deps.send(head, block.id)
  } catch (error) {
    return { block: block.id, delivery: asFault(error, "delivery_refused") }
  }
  return { block: block.id }
}

/** §7.2's run gesture from a door: EXTERNAL RUN INGRESS — the run gesture the
 * model performs through sys_run, performed deterministically from a
 * door: same branch, same setup tail, same spawn note, same dispatch
 * carries; only the author differs (the door's own provenance, never
 * a model pass). A client that needs a sub-agent NOW composes it from
 * this one primitive — the model path stays untouched beside it. */
export type RunIngress = Readonly<{
  head: HeadName
  /** docs/LIVE.md THE LINE WAITS: an empty opening birthed an unwoken
   * live line — the door computed the verdict once; callers read it
   * here, never by re-parsing the body. */
  waiting: boolean
}>

export type RunIngressDeps = IngressDeps &
  Readonly<{
    /** §10.18: the composition-admitted provider names — a carried
     * model/config validates against them, the one reader. */
    providers?: readonly string[]
    /** §7.5: the born head becomes runnable. */
    wake: (head: HeadName) => void
    /** docs/LIVE.md: whether a carried config names a streaming model —
     * the one gate on THE WAITING LINE (an empty opening). */
    liveCapable?: (model: Readonly<{ provider: string; model: string }>) => Promise<boolean>
  }>

export const ingressRun = async (deps: RunIngressDeps, caller: HeadName, body: JsonValue): Promise<RunIngress> => {
  if (!isJsonObject(body)) throw fault("run_invalid", { expected: "{ context?: [refs], input: string, name?, wait?, config?, store? }" })
  const opening = body["input"]
  if (typeof opening !== "string") {
    throw fault("run_invalid", { observed: typeof opening, expected: "input: the opening ask — a head with no first input is never scheduled" })
  }
  // THE LINE WAITS (docs/LIVE.md): an empty opening is legal for a
  // LIVE line alone — the head is born UNWOKEN and unscheduled, its
  // door stands, and the caller's first settled transcript is the
  // first input that schedules it. The head patterns' law holds for
  // everything else: a chat head with no first input would be a ghost
  // nothing ever wakes.
  const waiting = opening.trim() === ""
  if (waiting) {
    const config = body["config"] === undefined ? undefined : readModelConfigValue(body["config"] as JsonValue)
    const live = config !== undefined && (await deps.liveCapable?.(config.model)) === true
    if (!live) {
      throw fault("run_invalid", {
        observed: "empty input",
        expected: "input: the opening ask — only a LIVE line (a config naming a streaming model) may open waiting; a head with no first input is otherwise never scheduled",
      })
    }
  }
  const wait = body["wait"] === true
  // §6.9: a lost fence here is congestion — the re-read recomposes,
  // paced by the one fence delay; a bare `continue` once spun hot.
  for (let lost = 0; ; lost += 1) {
    if (lost > 0) await sleepUnlessAborted(fenceDelayMs(lost - 1))
    const at = await deps.records.snapshot()
    const state = at.head(caller)
    if (state === undefined) throw fault("head_unknown", { head: caller })
    if (state.status !== "open") throw fault("head_closed", { head: caller })

    // THE STANDING PROMPT rides THE VALUE READER (§8.2) with the §14.1
    // execution dereference — the exact reading sys_run's admission
    // performs, over the caller's fold at the branch point: an
    // instruction a model runs under is a BLOCK, the same for every
    // modality; a door names it (a standing key like a run module's
    // `run/<name>/prompt`, or a digest) or mints a literal, scrubbed
    // like every ingress — never a second text lane.
    const base = state.tip // the branch point: the child inherits the caller's store, the caller's own chain never moves
    const read = (id: BlockId): Block | undefined => at.block(id)
    const fold = foldMap(read, base)
    const view = new StepView(at, fold)

    // A carried model/config validates through the ONE reader (§10.18)
    // and rides the child's setup exactly as a dispatch carry would.
    const carries: { key: MapKey; block: BlockId | null }[] = []
    const extra: Block[] = []
    // §14.3: the door DIALS the child's table at birth — the
    // store's own dial vocabulary only: `tools/<name> = false|true`
    // hides one instruction, `table/held = [names]` holds EXACTLY the
    // named set (the scalable form — a tool added tomorrow does not
    // leak into an attenuated head). The door gates the key class and
    // routes the write through the ONE admission over the caller's
    // fold at the branch point, so monotonicity holds by construction
    // — a hand-rolled shape check here once let a door dial UNHIDE an
    // inherited `false` and WIDEN an inherited held table.
    const DIALS_EXPECTED = 'store: [{ key: "tools/<name>", value: boolean } | { key: "table/held", value: ["sys_send", ...] }] — the child\'s table dials'
    if (body["store"] !== undefined) {
      if (!Array.isArray(body["store"])) throw fault("run_invalid", { expected: DIALS_EXPECTED })
      for (const held of body["store"]) {
        if (!isJsonObject(held) || typeof held["key"] !== "string") throw fault("run_invalid", { expected: DIALS_EXPECTED })
        const dialKey = mapKeyFrom(held["key"])
        const kind = classifyKey(dialKey).kind
        const dialValue = held["value"]
        const isDial = (kind === "tool" && typeof dialValue === "boolean") || (kind === "table-held" && dialValue !== undefined && dialValue !== null)
        if (!isDial) throw fault("run_invalid", { observed: held["key"], expected: DIALS_EXPECTED })
        const write = admitStoreWrite(view, dialKey, dialValue as JsonValue, { provenance: viaHttp() })
        extra.push(...write.minted)
        carries.push({ key: dialKey, block: write.block })
      }
    }
    // §13.3 THE SYSTEM REGION IS A BIRTH STATEMENT: `context` is the
    // head's WHOLE standing declaration — an ordered list of
    // references, each read by the one §8.2 reader NOW with the §14.1
    // execution dereference (a tools/* key names its implementation).
    // No list means a bare head whose standing region is its note.
    const declared: BlockId[] = []
    if (body["context"] !== undefined) {
      if (!Array.isArray(body["context"])) {
        throw fault("run_invalid", { expected: "context: an ordered array of references — sha256 ids, standing keys, or literal text entries" })
      }
      for (const [at, element] of body["context"].entries()) {
        const ref = readExecutionValue(view, redactJson(deps.redact, element as JsonValue), `$.context[${at}]`, viaHttp())
        extra.push(...ref.minted)
        declared.push(ref.block)
      }
    }
    if (body["config"] !== undefined) {
      const config = readModelConfigValue(body["config"] as JsonValue)
      if (config === undefined) throw fault("model_config_invalid", { expected: "{ model: { provider: string, model: string }, params?: object }" })
      checkProvider(config, deps.providers)
      // The same content shape admission's own write mints (§8.1): the
      // config object as one json part — readStoredJson reads it back.
      const configBlock = Block.create({
        type: MESSAGE_TYPE,
        payload: { role: "assistant", parts: [{ kind: "json", value: body["config"] as JsonValue }] },
        provenance: viaHttp(),
        parents: [],
      })
      extra.push(configBlock)
      carries.push({ key: MODEL_CONFIG_KEY, block: configBlock.id })
    }
    // The opening ask anchors at the branch point — the same gesture
    // at a moved caller is a NEW block, so a minted name never
    // collides across repeats of one ask (§6.6: names are never
    // reused; the first dial once claimed run/<hash> forever and every
    // later dial of the same words answered head_name_reused).
    const input = Block.create({
      type: MESSAGE_TYPE,
      payload: redactJson(deps.redact, { role: "user", parts: [{ kind: "text", text: opening }] }),
      provenance: viaHttp(),
      parents: [base],
    })
    // An explicit name is the caller's own claim — taken means taken
    // (the model path's law). A MINTED name climbs deterministically
    // past spent names: the same ask at an unmoved caller is a new
    // head, not a replay.
    let name: HeadName
    if (typeof body["name"] === "string" && body["name"] !== "") {
      name = headNameFrom(body["name"])
    } else {
      let claim = mintedHeadName("run", input.id)
      for (let n = 2; at.head(claim) !== undefined; n += 1) claim = headNameFrom(`${mintedHeadName("run", input.id) as string}-${n}`)
      name = claim
    }
    const mirrors = [...new Set(declared.flatMap((pin) => mirrorToolKeys(fold, read, pin)))]
    const setup = runSetup(read, base, declared, name, caller, mirrors, wait, carries)
    // §7.2/§13.3: THE ONE FOOTPRINT — a spawn is visible WHERE IT
    // HAPPENED. The model's sys_run lands a call/result pair on the
    // caller's chain and every projection (the glass's head chip, the
    // window's exchange) derives from that one record; a door's run
    // once left the caller's chain untouched and the call button's
    // line was invisible in the very history that spawned it. The SAME
    // pair lands here, wearing the door's provenance — only the author
    // differs, exactly the gesture's law.
    const footprint = Block.create({
      type: MESSAGE_TYPE,
      payload: {
        role: "tool_call",
        tool: SYS_RUN,
        input: redactJson(deps.redact, {
          ...(Array.isArray(body["context"]) ? { context: body["context"] as JsonValue } : {}),
          input: opening,
          ...(typeof body["name"] === "string" && body["name"] !== "" ? { name: body["name"] } : {}),
          ...(wait ? { wait: true } : {}),
        }),
        targets: Object.fromEntries(declared.map((pin, at) => [`context${at}`, pin])),
      },
      provenance: viaHttp(),
      parents: [base, ...declared],
    })
    const ack = Block.create({
      type: MESSAGE_TYPE,
      payload: { role: "tool_result", call: footprint.id, status: "ok", head: name as string },
      provenance: viaHttp(),
      parents: [footprint.id],
    })
    try {
      await deps.records.commit({
        blocks: [...extra, ...setup.blocks, input, footprint, ack],
        headChanges: [
          // A waiting line queues NOTHING: its empty anchor never
          // delivers, so a reboot cannot wake a pass that has nothing
          // to say — the first transcript is the first delivery.
          Head.create(name, setup.tip, waiting ? [] : [input.id]),
          new Head(state).advance(ack.id, 0),
        ],
      })
    } catch (error) {
      // A rival door claimed the name between snapshot and commit, or
      // the caller's own pass moved the chain under the footprint —
      // re-read and land again; an explicit name's collision is the
      // caller's to hear.
      if (isFault(error) && error.fault.code === HEAD_FENCE_LOST) continue
      if (isFault(error) && error.fault.code === "head_name_reused" && (typeof body["name"] !== "string" || body["name"] === "")) continue
      throw error
    }
    if (!waiting) deps.wake(name)
    return { head: name, waiting }
  }
}

/** §7.2/§10.22: EXTERNAL MODEL SELECTION — the client's deterministic
 * write of `model/config` on a STANDING head. The same ONE store
 * mechanism the model's own gesture rides: a sys_store call/result
 * pair on the chain (§8.3, read back by the one fold), the same
 * config reader and provider fence (§10.18) — only the author differs
 * (the door's provenance, no model pass). The head's next pass
 * resolves the new selection by construction; `null` clears back to
 * the composition default. */
export type ModelIngress = Readonly<{ head: HeadName; model: Readonly<{ provider: string; model: string }> | null }>

export type ModelIngressDeps = Readonly<{
  records: RecordStore
  /** §10.18: the composition-admitted provider names — the one fence. */
  providers?: readonly string[]
}>

export const ingressModel = async (deps: ModelIngressDeps, head: HeadName, config: JsonValue): Promise<ModelIngress> => {
  const clearing = config === null || config === ""
  const read = clearing ? undefined : readModelConfigValue(config)
  if (!clearing) {
    if (read === undefined) {
      throw fault("model_config_invalid", { expected: "{ model: { provider: string, model: string }, params?: object } — or null to clear back to the default" })
    }
    checkProvider(read, deps.providers)
  }
  // §6.9: the lost-fence re-read is paced, never a hot spin.
  for (let lost = 0; ; lost += 1) {
    if (lost > 0) await sleepUnlessAborted(fenceDelayMs(lost - 1))
    const at = await deps.records.snapshot()
    const state = at.head(head)
    if (state === undefined) throw fault("head_unknown", { head })
    if (state.status !== "open") throw fault("head_closed", { head })
    const blocks: Block[] = []
    let value: JsonValue = ""
    let targets: Readonly<{ [field: string]: BlockId }> = {}
    let record: JsonValue = { key: MODEL_CONFIG_KEY as string, block: null }
    if (!clearing) {
      // The same content shape admission's own write mints (§8.1): the
      // config object as one json part — readStoredJson reads it back.
      const minted = Block.create({
        type: MESSAGE_TYPE,
        payload: { role: "assistant", parts: [{ kind: "json", value: config }] },
        provenance: viaHttp(),
        parents: [],
      })
      blocks.push(minted)
      value = minted.id
      targets = { block: minted.id }
      record = { key: MODEL_CONFIG_KEY as string, block: minted.id }
    }
    const call = Block.create({
      type: MESSAGE_TYPE,
      payload: { role: "tool_call", tool: SYS_STORE, input: { key: MODEL_CONFIG_KEY as string, value }, targets },
      provenance: viaHttp(),
      parents: [state.tip, ...Object.values(targets)],
    })
    const settled = Block.create({
      type: MESSAGE_TYPE,
      payload: { role: "tool_result", call: call.id, status: "ok", store: record },
      provenance: viaHttp(),
      parents: [call.id, ...Object.values(targets)],
    })
    blocks.push(call, settled)
    try {
      await deps.records.commit({ blocks, headChanges: [new Head(state).advance(settled.id, 0)] })
    } catch (error) {
      if (isFault(error) && error.fault.code === HEAD_FENCE_LOST) continue // a racing pass moved the tip; the selection lands after it
      throw error
    }
    return { head, model: read?.model ?? null }
  }
}

/** §7.2's close gesture from a door: EXTERNAL CLOSE INGRESS — §6.7's one close
 * mechanism performed from a door: terminals for anything unfinished,
 * the advance-close, the closure delivery to the caller, all in one
 * commit — exactly what sys_close performs, with the door's own
 * provenance and no model pass. Idempotent: a head already closed
 * answers its state instead of faulting. */
export type CloseIngress = Readonly<{ head: HeadName; status: "closed" | "already-closed" }>

export type CloseIngressDeps = Readonly<{
  records: RecordStore
  /** §7.5: the closure's target becomes runnable; the closed head's
   * own wake lets its plumbing notice and sever. */
  wake: (head: HeadName) => void
}>

export const ingressClose = async (deps: CloseIngressDeps, head: HeadName): Promise<CloseIngress> => {
  // §6.9: the lost-fence re-read is paced, never a hot spin.
  for (let lost = 0; ; lost += 1) {
    if (lost > 0) await sleepUnlessAborted(fenceDelayMs(lost - 1))
    const at = await deps.records.snapshot()
    const state = at.head(head)
    if (state === undefined) throw fault("head_unknown", { head })
    if (state.status !== "open") return { head, status: "already-closed" }
    const closing = closeWithTerminals(
      (id) => at.block(id),
      (name) => at.head(name),
      state,
      { code: "head_closed", detail: { via: "http" } },
    )
    try {
      await deps.records.commit({ blocks: [...closing.blocks], headChanges: [...closing.changes] })
    } catch (error) {
      if (isFault(error) && error.fault.code === HEAD_FENCE_LOST) continue // a racing pass moved the tip; re-read and close what stands
      throw error
    }
    for (const change of closing.changes) deps.wake(change.name)
    return { head, status: "closed" }
  }
}
