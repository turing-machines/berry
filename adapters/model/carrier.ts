import type { Fault } from "../../core/fault.ts"
import { fault, isFault } from "../../core/fault.ts"
import { isJsonObject } from "../../core/json.ts"
import { HEAD_CLOSED, HEAD_UNKNOWN } from "../../core/head.ts"
import type { LiveWire, Model, ModelConfig, ModelContext, ModelEvent } from "../../ports/model.ts"
import { MODEL_MEDIA_UNSUPPORTED, MODEL_REJECTED, NO_CARRIER } from "../../ports/model.ts"
import type { Log } from "../../ports/log.ts"
import { SILENT } from "../../ports/log.ts"

/**
 * THE CARRIER — the resource-delivery layer between the machine and
 * every model adapter (a cloud provider, an aggregator, a local
 * process). Network and provider instability — transient transport
 * errors, stalled streams, empty responses, rate limits — is handled
 * entirely here, below the Model port; none of it surfaces to the
 * machine as a fault class. The machine consumes results; which model
 * serves them is the user's `model/config` selection, and this layer
 * never substitutes it.
 *
 * The port contract this layer enforces for EVERY adapter: a stream
 * flows, ends, or faults within the configured patience — it never
 * hangs. What does cross the port:
 *  - Deterministic model faults, untouched (model_rejected,
 *    model_media_unsupported, model_no_progress, a gone head):
 *    retrying them would end identically forever; the machine
 *    teaches.
 *  - `no_carrier` — a stream that failed AFTER its first event. A
 *    started stream is never restarted or spliced by this layer (two
 *    generations inside one pass are unrepresentable; the openai SDK
 *    enforces the same rule client-side); re-running the whole PASS
 *    is the machine's own concern, exactly like a lost fence.
 *  - `{kind: "retry"}` events IN the stream — each retry stated
 *    in-band before its sleep, so head attribution and the register
 *    mirror ride the one existing observe channel; no side channels,
 *    nothing silent.
 *
 * Retries are bounded (jittered backoff 0.5s to the 60s cap,
 * Retry-After honored and clamped): the cumulative scheduled backoff
 * of one delivery never exceeds the patience wall — exhaustion is a
 * terminal `no_carrier`, and §10.13's ladder above the port owns the
 * pass-level story. An unquenchable retry is a known bug class in
 * this house; every loop here carries its terminal. The pass's own
 * abort cuts any rung early (§7.7: a stop never waits out a backoff).
 * Vendor quirks stay in the adapters' declared absorbers (§10.17);
 * this layer is vendor-blind by construction.
 */
export type CarrierWalls = Readonly<{
  silenceMs: number
  progressMs: number
  midSilenceMs?: number
  /** The cumulative pre-flow backoff budget for one delivery —
   * summed scheduled delays, so the bound is deterministic under an
   * injected sleep. Exhaustion faults `no_carrier` terminally. */
  patienceMs?: number
}>

/** The default mid-stream silence wall. Reasoning models lawfully
 * pause for tens of seconds between deltas (interleaved thinking): a
 * 20s wall once killed a live minimax mid-thought, and every redo
 * burned a fresh generation into the same wall — the stalls were this
 * machine's own. The selected model's card raises this floor per
 * model (§10.22 `reasoning.stallFloorMs` — the carrier reads a number
 * that follows the ref, staying vendor-blind); 120s is the default
 * for a cardless model. */
export const MID_STREAM_SILENCE_MS = 120_000

/** The default pre-flow patience: the summed backoff a delivery may
 * schedule before a stream's first event. Ten minutes outlasts any
 * real provider incident worth waiting through inside ONE pass;
 * beyond it the delivery is dead, not slow — the terminal
 * `no_carrier` hands the story to §10.13's ladder. */
export const PRE_FLOW_PATIENCE_MS = 600_000

const MODEL_TIMEOUT = "model_timeout"
const MODEL_NO_PROGRESS = "model_no_progress"
const MODEL_EMPTY_STREAM = "model_empty_stream"

const INITIAL_RETRY_MS = 500
const MAX_RETRY_MS = 60_000
/** Stainless canon: a server-stated Retry-After beyond this is not a
 * schedule, it is a shrug — the carrier keeps its own backoff. */
const RETRY_AFTER_CLAMP_MS = 60_000

export type CarrierOpts = Readonly<{
  walls: CarrierWalls
  log?: Log
  /** Injectable for witnesses; a real carrier sleeps the retry delay
   * (aborts cut it) and rolls real jitter. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>
  random?: () => number
}>

/** Deterministic model faults cross the port untouched — retrying
 * them would end identically; everything else is transport and is
 * retried here. */
const isModelFault = (failure: Fault): boolean =>
  failure.code === MODEL_REJECTED ||
  failure.code === MODEL_MEDIA_UNSUPPORTED ||
  failure.code === MODEL_NO_PROGRESS ||
  failure.code === HEAD_CLOSED ||
  failure.code === HEAD_UNKNOWN

/** The server's own schedule, when it states one — `retry-after-ms`
 * first (milliseconds), then `retry-after` (seconds or HTTP-date),
 * read from whatever headers shape the thrown error carries. */
const retryAfterMs = (error: unknown): number | undefined => {
  const headers = (error as { headers?: unknown })?.headers
  const get = (name: string): string | undefined => {
    if (headers === null || headers === undefined) return undefined
    const viaGet = (headers as { get?: (n: string) => string | null }).get
    if (typeof viaGet === "function") return viaGet.call(headers, name) ?? undefined
    const plain = (headers as Record<string, unknown>)[name]
    return typeof plain === "string" ? plain : undefined
  }
  const ms = get("retry-after-ms")
  if (ms !== undefined) {
    const parsed = Number.parseFloat(ms)
    if (Number.isFinite(parsed)) return parsed
  }
  const seconds = get("retry-after")
  if (seconds !== undefined) {
    const parsed = Number.parseFloat(seconds)
    if (Number.isFinite(parsed)) return parsed * 1000
    const dated = Date.parse(seconds) - Date.now()
    if (Number.isFinite(dated)) return dated
  }
  return undefined
}

const retryDelayMs = (attempt: number, error: unknown, random: () => number): number => {
  const stated = retryAfterMs(error)
  if (stated !== undefined && stated >= 0 && stated <= RETRY_AFTER_CLAMP_MS) return Math.round(stated)
  const backoff = Math.min(INITIAL_RETRY_MS * 2 ** (attempt - 1), MAX_RETRY_MS)
  return Math.round(backoff * (1 - random() * 0.25))
}

const asTransportFault = (error: unknown): Fault =>
  isFault(error) ? error.fault : { code: "model_transport", detail: String(error).slice(0, 200) }

/** §10.11: the walls — silence and progress — applied to every
 * provider stream. A fired wall aborts the attempt FIRST, so a wedged
 * SDK read rejects and the fault can escape the stream it convicts. */
async function* wallEvents(events: AsyncIterable<ModelEvent>, walls: CarrierWalls, abort: () => void): AsyncIterable<ModelEvent> {
  const iterator = events[Symbol.asyncIterator]()
  let progressDeadline = Date.now() + walls.progressMs
  let spoke = false
  try {
    while (true) {
      // After the first event the mid wall stands ALONE — min()-mixing
      // it with the pre-flow wall once clamped every card-raised floor
      // (600s reasoning stalls included) to composition's 60s, and
      // each redo burned a fresh generation into the same wall.
      const result = await race(iterator.next(), spoke ? walls.midSilenceMs ?? MID_STREAM_SILENCE_MS : walls.silenceMs, progressDeadline)
      if (result.done === true) return
      const event = result.value
      spoke = true
      if (event.kind !== "reasoning") progressDeadline = Date.now() + walls.progressMs
      yield event
    }
  } catch (error) {
    abort()
    throw error
  } finally {
    await iterator.return?.(undefined).catch(() => undefined)
  }
}

const race = async (
  next: Promise<IteratorResult<ModelEvent>>,
  silenceMs: number,
  progressDeadline: number,
): Promise<IteratorResult<ModelEvent>> => {
  let silenceTimer: ReturnType<typeof setTimeout> | undefined
  let progressTimer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      next,
      new Promise<never>((_resolve, reject) => {
        silenceTimer = setTimeout(() => reject(fault(MODEL_TIMEOUT, { silenceMs })), silenceMs)
      }),
      new Promise<never>((_resolve, reject) => {
        const ms = Math.max(0, progressDeadline - Date.now())
        progressTimer = setTimeout(() => reject(fault(MODEL_NO_PROGRESS, {})), ms)
      }),
    ])
  } finally {
    clearTimeout(silenceTimer)
    clearTimeout(progressTimer)
  }
}

const sleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    const timer = setTimeout(done, ms)
    function done(): void {
      clearTimeout(timer)
      signal.removeEventListener("abort", done)
      resolve()
    }
    signal.addEventListener("abort", done, { once: true })
  })

/** §10.22: the walls for THIS delivery — the selected model's card
 * may raise the mid-stream silence floor (a reasoning model lawfully
 * pauses longer than the universal wall); ANY failed card answer,
 * thrown or rejected, degrades to the universal walls — never to a
 * failed pass. */
const effectiveWalls = async (inner: Model, config: ModelConfig, walls: CarrierWalls): Promise<CarrierWalls> => {
  let floor: number | undefined
  try {
    floor = (await inner.card?.(config.model))?.reasoning?.stallFloorMs
  } catch {
    floor = undefined
  }
  if (floor === undefined) return walls
  return { ...walls, midSilenceMs: Math.max(walls.midSilenceMs ?? MID_STREAM_SILENCE_MS, floor) }
}

/** One attempt after another until the stream succeeds or the
 * patience wall exhausts — the generator the machine consumes in
 * place of the raw adapter stream. */
async function* deliver(
  inner: Model,
  config: ModelConfig,
  context: ModelContext,
  signal: AbortSignal,
  opts: CarrierOpts,
): AsyncIterable<ModelEvent> {
  const log = opts.log ?? SILENT
  const walls = await effectiveWalls(inner, config, opts.walls)
  const patienceMs = walls.patienceMs ?? PRE_FLOW_PATIENCE_MS
  let scheduledMs = 0
  for (let attempt = 1; ; attempt += 1) {
    if (signal.aborted) return
    // Each attempt gets its own abort seam chained to the pass's: the
    // walls kill a wedged read through it, and the pass's own stop
    // cuts everything (§7.7).
    const attemptAbort = new AbortController()
    const cut = (): void => attemptAbort.abort()
    signal.addEventListener("abort", cut, { once: true })
    let flowed = false
    try {
      const stream = inner.generate(config, context, attemptAbort.signal)
      for await (const event of wallEvents(stream, walls, () => attemptAbort.abort())) {
        flowed = true
        yield event
      }
      if (flowed) return
      // A response with zero events is a transport failure, never a
      // lawful end: every lawful stream ends with its `end` event.
      throw fault(MODEL_EMPTY_STREAM, { attempt })
    } catch (error) {
      if (signal.aborted) return // §7.7: the stop cuts every retry; the pass's own abort story owns the ending
      const failure = asTransportFault(error)
      if (isModelFault(failure)) throw error // deterministic model conduct — the machine judges
      if (flowed) {
        // A stream that failed after its first event is never
        // restarted or spliced here — one pass, one generation. The
        // machine re-runs the PASS, exactly as it re-runs a lost
        // fence. The detail NAMES the killer: the hint depends on the
        // cause, and a bare code on a status pill once left the
        // operator guessing which of three failure classes was live.
        const silence = isFault(error) && isJsonObject(error.fault.detail) && typeof error.fault.detail["silenceMs"] === "number" ? error.fault.detail["silenceMs"] : undefined
        const message =
          failure.code === "model_timeout"
            ? `the provider went silent mid-generation${silence === undefined ? "" : ` (${silence}ms without an event)`} — the selected model/provider is stalling; the pass re-runs`
            : `the connection failed mid-generation (${failure.code}) — the pass re-runs`
        throw fault(NO_CARRIER, { after: failure.code, ...(silence === undefined ? {} : { silenceMs: silence }), message })
      }
      const delayMs = retryDelayMs(attempt, error, opts.random ?? Math.random)
      // Exhaustion is TERMINAL: the summed schedule is the bound, so an
      // injected sleep witnesses it deterministically. Beyond the
      // patience wall the delivery is dead, not slow.
      if (scheduledMs + delayMs > patienceMs) {
        throw fault(NO_CARRIER, {
          after: failure.code,
          attempts: attempt,
          scheduledMs,
          message: `the provider never opened a stream — ${attempt} attempts exhausted the carrier's patience (${patienceMs}ms of backoff); the pass re-runs`,
        })
      }
      scheduledMs += delayMs
      log.warn("carrier retry", { attempt, delayMs, code: failure.code })
      // The retry states itself IN the stream: head attribution and
      // the register mirror ride the one observe channel.
      yield { kind: "retry", attempt, delayMs, fault: failure }
      await (opts.sleep ?? sleep)(delayMs, signal)
    } finally {
      signal.removeEventListener("abort", cut)
      attemptAbort.abort() // the attempt ended either way; nothing may keep a provider read pending
    }
  }
}

/** Wrap a standing live wire so its turns wear the same walls — no
 * request retries here: the wire's own reopen logic (the pump's) owns
 * reconnection, and a turn that dies mid-flow surfaces exactly like
 * any failed stream. */
const walledWire = (wire: LiveWire, opts: CarrierOpts): LiveWire => ({
  ...wire,
  turn: (context: ModelContext, signal: AbortSignal): AsyncIterable<ModelEvent> => {
    const turnAbort = new AbortController()
    const cut = (): void => turnAbort.abort()
    signal.addEventListener("abort", cut, { once: true })
    const walled = wallEvents(wire.turn(context, turnAbort.signal), opts.walls, () => turnAbort.abort())
    return (async function* () {
      try {
        yield* walled
      } finally {
        signal.removeEventListener("abort", cut)
      }
    })()
  },
})

/** One wrap at composition covers every adapter behind the registry,
 * live turns included. The card and the catalog cross untouched —
 * facts are the adapters'; this layer only reads one number of one
 * card (the stall floor) and names no vendor. */
export const carrier = (inner: Model, opts: CarrierOpts): Model => ({
  generate: (config, context, signal) => deliver(inner, config, context, signal, opts),
  ...(inner.live === undefined
    ? {}
    : {
        live: async (config: ModelConfig, context: ModelContext, signal: AbortSignal) =>
          walledWire(await inner.live!(config, context, signal), { ...opts, walls: await effectiveWalls(inner, config, opts.walls) }),
      }),
  ...(inner.card === undefined ? {} : { card: (ref: Parameters<NonNullable<Model["card"]>>[0]) => inner.card!(ref) }),
  ...(inner.list === undefined ? {} : { list: () => inner.list!() }),
})
