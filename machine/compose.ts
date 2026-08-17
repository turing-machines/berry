import type { JsonValue } from "../core/json.ts"
import { isJsonObject } from "../core/json.ts"
import type { Fault } from "../core/fault.ts"
import { fault } from "../core/fault.ts"
import type { BlockId } from "../core/codec.ts"
import type { Block } from "../core/block.ts"
import { Block as BlockClass, machineProvenance, MESSAGE_TYPE, sendAwaitsReply, sendSenderOf } from "../core/block.ts"
import type { HeadState } from "../core/head.ts"
import type { RecordSnapshot } from "../core/store-model.ts"
import { decodeMessage } from "../core/message.ts"
import { classifyKey, foldStoreView, inCanonicalKeyOrder, MODEL_CONFIG_KEY, readStoredJson, type StoreEntry } from "../core/store.ts"
import { effectiveBudget, foldWindow, windowBoundaryOf } from "../core/window.ts"
import type { ModelConfig, WindowMessage } from "../ports/model.ts"
import { redactJson } from "../ports/log.ts"
import { composeBrief, composeContext, projectContext } from "../mmi/context.ts"
import { glimpseOf, projectParts, renderResult } from "../mmi/result-render.ts"
import type { ToolEntry } from "../core/contracts.ts"
import { COMPUTER_CAPABILITY } from "./systool-table.ts"
import { readModelConfigValue } from "./admission.ts"
import { StepView } from "./step-view.ts"
import type { StepParts } from "./step.ts"
import { headNoteAt } from "./unfinished.ts"
import { DELIVERY_OP } from "./unfinished.ts"
import { routeOf, TOOL_ROUTE_UNGRANTED } from "./projection.ts"
import { DEFAULT_MEDIA_BUDGET_BYTES, makeTextPool, materializeDeliveries, materializeTrailing, mediaReader, trailingExchange } from "./media.ts"

/** §9.5/§10.5: a window block's price is its COMPACT projected size —
 * the historical form, blob text unexpanded. Every expansion the
 * request later carries beyond this price (trailing blob text, media
 * text) draws the ONE §10.5 pool, so the gauge still states what the
 * request carries: price + pool grants. Anything unprojectable falls
 * back to the stored measure. */
const projectedSizeOf = (read: (id: BlockId) => Block | undefined, block: Block, stored: (block: Block) => number): number => {
  if (block.type !== MESSAGE_TYPE) return stored(block)
  try {
    const message = decodeMessage(block.payload)
    if (message.role === "tool_call") return stored(block)
    if (message.role === "tool_result") return JSON.stringify(renderResult(read, message)).length
    return JSON.stringify(projectParts(read, message.parts)).length
  } catch {
    return stored(block)
  }
}

/** §16.1 compose: the captured snapshot through the neutral
 * ModelContext — deliveries prepared uncommitted, StoreView folded
 * from the captured tip, system region, tools, config and Window projected.
 * Deterministic for the StepView (§16.7); every fault it throws is
 * the `compose` class of §10.13. Carved beside the Step (§16.2): the
 * pass lifecycle runs it, never the other way around. */
/** §7.5 THE ASKED ANSWER RETURNS — the debt derivation: the senders
 * whose latest reply-awaiting envelope to this line arrived after
 * this line's last DELIVERED send to them. Derived from the visible
 * window alone (§9.4), nothing stored; the intent is the SENDER's
 * declared reply flag, never a guess — a one-way send (reply: false,
 * and every machine relay) creates no debt, so answer loops are
 * unrepresentable. A send clears debt by its ACK's `enqueued.head` —
 * the one resolved name the record states (§15.9): the spelled input
 * may say "caller" (§7.5 THE ROLE IS AN ADDRESS) and a faulted send
 * delivered nothing, so the input is neither the name nor the fact.
 * The Step settles the debt mechanically at rest
 * (the resting words are delivered back as a machine sys_send pair),
 * so an exhortation layer — a region hint, a brief tail — no longer
 * exists to be ignored; a live model in a refusal monologue ignored
 * all four statements at once. */
export const unansweredSendersOf = (
  read: (id: BlockId) => Block | undefined,
  blocks: readonly Block[],
  ownHead: string,
): ReadonlySet<string> => {
  const awaiting = new Map<string, boolean>()
  for (const block of blocks) {
    if (block.type !== MESSAGE_TYPE) continue
    const message = decodeMessage(block.payload)
    if (message.role === "tool_call") continue
    if (message.role === "tool_result") {
      if (message.status !== "ok") continue
      const enqueued = message.extension["enqueued"]
      if (isJsonObject(enqueued) && typeof enqueued["head"] === "string") awaiting.set(enqueued["head"], false)
      continue
    }
    for (const part of message.parts) {
      if (part.kind !== "block") continue
      const target = read(part.block)
      if (target === undefined) continue
      const sender = sendSenderOf(target.provenance)
      if (sender !== undefined && sender !== ownHead && sendAwaitsReply(target.provenance)) awaiting.set(sender, true)
    }
  }
  return new Set([...awaiting.entries()].filter(([, owed]) => owed).map(([head]) => head))
}

export const composePass = async (parts: StepParts, state: HeadState, snapshot: RecordSnapshot) => {
  // §8.2: the head's standing store folds ONCE from the captured tip
  // and lives inside the StepView — admission's resolveKey and
  // composition read the same table. A view built before the fold
  // answered key_unknown for a tool that stood, projected and ran on
  // a live trajectory, and the model lost its read-back loop.
  const standingStore = foldStoreView((id) => snapshot.block(id), state.tip)
  const view = new StepView(snapshot, standingStore)

  // §7.3: the captured queue prefix becomes chained first-parent user
  // blocks, prepared before the provider call and committed only with
  // the settlement (§7.4).
  const deliveries: Block[] = []
  let chainTip: BlockId = state.tip
  for (const queued of state.inputQueue) {
    const delivery = BlockClass.create({
      type: MESSAGE_TYPE,
      payload: { role: "user", parts: [{ kind: "block", block: queued }] },
      provenance: machineProvenance(DELIVERY_OP),
      parents: [chainTip, queued],
    })
    view.addBlock(delivery)
    deliveries.push(delivery)
    chainTip = delivery.id
  }

  // §16.1: the one standing fold, shared with admission.
  const reader = (id: BlockId) => view.block(id)
  // §9.1/§10.22: the config resolves before projection, and the ONE
  // card answers every per-model fact of this pass — modalities for
  // the §10.3 media decision (machine/media.ts), the context length
  // for the §9.5 wall. An absent card degrades whole: text-only, no
  // window declaration.
  const config = resolveConfig(parts, standingStore, reader)
  const card = await parts.model.card?.(config.model)
  const modalities = card?.modalities

  // §9.4: the window/after boundary with its establishing pair — the
  // one shared derivation from the head's own store.
  const boundary = windowBoundaryOf(standingStore)

  // §9.5: the wall follows the resolved model — the card declares the
  // selected model's context length, composition converts by its own
  // measure, and the lesser ceiling cuts. Switching model/config
  // switches the wall with it; a cardless model leaves the fallback
  // standing.
  const declaredContext = parts.budget?.perToken === undefined ? undefined : card?.contextWindow
  // §9.5/§10.5: the measure prices the PROJECTION the wire will carry,
  // never the stored payload — a stored result holds compact part PINS
  // while projection expands each pin to its full inline text: a live
  // bash result holding hundreds of small line-buffered frames measured
  // kilobytes and shipped 3.3 MB past a 400k wall, and the provider's
  // deterministic refusal retried for twenty-four minutes.
  const base = parts.budget
  const budget =
    base === undefined
      ? undefined
      : effectiveBudget({ ...base, sizeOf: (block: Block) => projectedSizeOf(reader, block, base.sizeOf) }, declaredContext)

  const folded = foldWindow(reader, state.tip, boundary, budget)
  const windowBlocks = [...folded.blocks, ...deliveries]
  // §9.5/§10.14: ONE derivation of the window's size — the fold's own
  // measure of its final slice, plus the deliveries this frame minted,
  // each priced where it is born; no re-measure exists to disagree.
  const windowSize = budget === undefined ? 0 : folded.size + deliveries.reduce((sum, block) => sum + budget.sizeOf(block), 0)

  // §10.5: materialized text pays the WINDOW budget — ONE pool, the
  // effective ceiling minus the composed blocks, drawn by every text
  // lane below in standing-before-incidental order; the same measure
  // that cut the window prices what the request will actually carry,
  // so the provider's wall can never be met first (a 4.5 MB fetched
  // page once rode past a 400k wall inside a 300-char envelope).
  const textPool = budget === undefined ? undefined : makeTextPool(budget.max - windowSize)
  const media = mediaReader({
    modalities,
    budgetBytes: parts.mediaBudgetBytes ?? DEFAULT_MEDIA_BUDGET_BYTES,
    ...(textPool === undefined ? {} : { textPool }),
    blobBytes: (blob) => parts.blobs.get(blob),
  })

  // §10.4/§10.5: STANDING text draws the pool FIRST — the declared system region
  // (blob or literal), then the user tool declarations, then the
  // store listing: the head's own chosen control text; incidental
  // output never starves it. One walk prices AND projects (§9.2).
  const declared = await projectContext(standingStore, {
    block: reader,
    blobBytes: (blob) => parts.blobs.get(blob),
    ...(textPool === undefined ? {} : { pool: textPool }),
    ...(budget === undefined ? {} : { sizeOf: budget.sizeOf }),
  })

  // §10.14: eviction states itself — the size cut removed history the
  // model was never told about, and a model not told what left cannot
  // choose what to carry; compaction stays the model's own gesture.
  const evictionNotices: Fault[] =
    folded.evicted === 0
      ? []
      : [
          {
            code: "window_evicted",
            detail: {
              blocks: folded.evicted,
              mend: "the oldest blocks left the window by size — everything stays addressable in the record; to choose what history you keep, emit a continuity summary, store it under a key of yours, declare it in `context`, then set window/after to that store ack",
            },
          },
        ]

  const projection = parts.table.project(standingStore, reader)
  // Dispatch keeps the whole declared map, so a call against an
  // omitted route still answers with its precise fault (§14.4).
  const userTools = new Map<string, Extract<ToolEntry, { kind: "user" }>>(
    projection.tools.flatMap((t) => (t.entry.kind === "user" ? [[t.tool as string, t.entry]] : [])),
  )
  const computerGranted = parts.table.grants(COMPUTER_CAPABILITY)
  // §14.4: projection omits an ungranted route — a computer-routed
  // declaration never projects on a machine without the capability;
  // the notice teaches instead of a dead tool. §13.1: composition
  // holds the bytes, so the one reader answers truthfully here.
  const notices: Fault[] = [...projection.notices, ...declared.notices, ...evictionNotices]
  const projectedTools: typeof projection.tools[number][] = []
  for (const t of projection.tools) {
    if (t.entry.kind === "user" && !computerGranted) {
      let route: "model" | "computer" | undefined
      try {
        route = await routeOf({ block: reader, blobBytes: (blob) => parts.blobs.get(blob) }, t.entry.block)
      } catch {
        route = undefined // an unresolvable pin projects; its call answers precisely
      }
      if (route === "computer") {
        notices.push({
          code: TOOL_ROUTE_UNGRANTED,
          detail: { tool: t.tool, route: "computer", mend: "this machine grants no Computer; the declaration stands but cannot run here" },
        })
        continue
      }
    }
    // §10.5/§14.4: a user declaration prices into the pool — an
    // over-window descriptor is omitted from projection with its
    // notice while dispatch keeps the route; the kernel's own
    // vectors (systools) never price, so the mending gestures
    // always stand.
    if (t.entry.kind === "user" && textPool !== undefined) {
      const chars = JSON.stringify(t.entry.descriptor).length
      if (!textPool.draw(chars)) {
        notices.push({
          code: "tool_over_window",
          detail: {
            tool: t.tool as string,
            chars,
            window: textPool.remaining(),
            mend: `re-store tools/${t.tool as string} with a leaner description and schema; the route still answers its calls`,
          },
        })
        continue
      }
    }
    projectedTools.push(t)
  }

  // §10.9: the STORE region — every standing free key with its
  // glimpse, canonical order: the head's own memory index, stated
  // where the model looks so no call is ever burned re-discovering
  // what it already holds. The entry's block id rides beside the
  // glimpse — it is the linkable name a later value parameter speaks.
  // §10.5: the listing prices line by line in canonical order; a dry
  // pool elides the TAIL with a stated count, never a silently
  // shorter index.
  const listing = inCanonicalKeyOrder(standingStore)
    .filter((entry) => classifyKey(entry.key).kind === "free")
    .map((entry) => ({
      key: entry.key as string,
      glimpse: glimpseOf(reader, entry.block) ?? ({ block: entry.block } as JsonValue),
    }))
  let storeListing = listing
  if (textPool !== undefined) {
    const shown: typeof listing = []
    for (const line of listing) {
      if (!textPool.draw(JSON.stringify(line).length)) break
      shown.push(line)
    }
    if (shown.length < listing.length) {
      notices.push({
        code: "store_listing_elided",
        detail: {
          shown: shown.length,
          elided: listing.length - shown.length,
          mend: "the window is too full to state every standing key — compact (window/after) or clear stale keys; every key still stands in the record",
        },
      })
      storeListing = shown
    }
  }

  // §10.3/§10.15: the trailing exchange — the pass the next generation
  // is continuing. Its sys_load blob targets materialize; its carry
  // returns. Everything older stays compact and carries nothing.
  const trailing = trailingExchange(windowBlocks)
  const trailingUnits = await materializeTrailing(reader, trailing.results, media.materializeUnit)
  const trailingResultIds = new Set(trailing.results.map((b) => b.id))

  // §10.3/§10.5: the prepared-input region materializes its
  // attachments (§3.6) — the media decision's second region.
  const deliveryUnits = await materializeDeliveries(reader, deliveries, media.materializeUnit)

  const window: WindowMessage[] = windowBlocks.map((block) => {
    if (block.type !== MESSAGE_TYPE) throw fault("trajectory_invalid", { block: block.id, type: block.type })
    const message = decodeMessage(block.payload)
    // §10.2/§15.9: projection derives here, once, against the StepView —
    // the adapter renders it and never reads a store.
    if (message.role === "tool_call") return { id: block.id, message }
    if (message.role === "tool_result") {
      const rendered = trailingResultIds.has(block.id)
        ? renderResult(reader, message, (blob) => trailingUnits.blobText.get(blob))
        : renderResult(reader, message)
      const carried = trailingUnits.media.get(block.id)
      return { id: block.id, message, rendered, ...(carried === undefined ? {} : { media: carried }) }
    }
    const projected = projectParts(reader, message.parts)
    const units = deliveryUnits.get(block.id)
    return { id: block.id, message, projected: units === undefined ? projected : [...projected, ...units] }
  })

  notices.push(...media.notices())

  // §10.9: the head's own LIVE spawned heads — every open head whose
  // standing `head` note names this one as caller (§13.3), the
  // same invisible-state law as PROCESSES: a live caller hand-kept a
  // store ledger of the four research lines it had launched because
  // nothing stated them. Derived from the snapshot alone (§8.4): the
  // note IS the link (§6.7), so a cleared note unlinks and a closed
  // head leaves the region by construction — nothing stored, nothing
  // to clean. A callee's law note names no caller, so a driven
  // callee never appears on anyone's region.
  // §7.5 THE ASKED ANSWER RETURNS: the debt is the Step's to settle
  // mechanically at rest — composition only carries the derivation.
  const owed = unansweredSendersOf(reader, windowBlocks, state.name as string)
  const spawned = snapshot.headsInNameOrder().flatMap((h: HeadState) => {
    if (h.status !== "open" || h.name === state.name) return []
    const note = headNoteAt((id) => snapshot.block(id), h.tip)
    return note !== undefined && note.caller === state.name ? [{ head: h.name as string, wait: note.wait }] : []
  })

  // §11.16 at the provider door: the whole composed context — pure
  // JSON by its types — passes the composition redactor through one
  // canonical text form, so a historic block a value leaked into
  // reads as its evidence mark with zero migration.
  // §11.16/§18.2: ModelContext is pure JSON by its types, so the one
  // canonical text round-trip scrubs every string in it.
  const context = redactJson(
    parts.redact,
    composeContext({
      system: declared.entries,
      store: storeListing,
      // §10.9: the head's own LIVE processes — invisible state stated
      // where the model looks, like STORE.
      processes: parts.manager?.liveFor(state.name) ?? [],
      spawned,
      announcements: parts.announcements?.() ?? [],
      window,
      brief: composeBrief(state.inputQueue.length > 0 ? "input" : "results", {
        clock: parts.clock?.(),
        workspace: parts.workspace,
        live: parts.liveModel,
        meter: parts.meter?.reading(),
        // §10.14: the gauge is the fold's own size under the same
        // EFFECTIVE budget that cut the window (§9.5), PLUS the §10.5
        // text the ONE pool granted — the gauge states what the
        // request carries, and the stated max follows the model.
        window: budget === undefined ? undefined : { size: windowSize + (textPool?.granted() ?? 0), max: budget.max, unit: budget.unit },
      }),
      tools: projectedTools,
      carry: parts.carries?.take(trailing.firstCall) ?? null, // §10.15
      notices,
    }),
  )

  // §14.3: the DIALED-OFF instructions — granted by composition
  // but hidden by this head's own store dials. Dispatch honors the
  // same set the projection cut, so a hidden systool cannot run on a
  // bare hallucinated name (a dial that only trimmed the prompt was a
  // filter, never a right).
  const projectedSys = new Set(projection.tools.flatMap((t) => (t.entry.kind === "sys" ? [t.tool as string] : [])))
  const hiddenSystools = new Set(parts.table.contracts().flatMap((c) => (projectedSys.has(c.name as string) ? [] : [c.name as string])))

  return { view, deliveries, chainTip, userTools, config, context, store: standingStore, hiddenSystools, owed }
}

/** §9.1/§10.18: `model/config` names one config block read by the
 * same reader the write door refused with (§8.2); it selects only a
 * composition-admitted model and can mint nothing. Exported as the
 * ONE resolution — Machine's doors serve the same fact the pass
 * composes, so no second derivation can disagree: the composer hands
 * its full fold's entry, an index door hands the single-key fold's
 * (core keeps the two folds from drifting, §8.4). */
export const modelConfigOf = (fallback: ModelConfig, entry: StoreEntry | undefined, reader: (id: BlockId) => Block | undefined): ModelConfig => {
  const block = entry === undefined ? undefined : reader(entry.block)
  const read = block === undefined ? undefined : readModelConfigValue(readStoredJson(block))
  return read ?? fallback
}

const resolveConfig = (parts: StepParts, store: ReturnType<typeof foldStoreView>, reader: (id: BlockId) => Block | undefined): ModelConfig =>
  modelConfigOf(parts.config, store.get(MODEL_CONFIG_KEY), reader)
