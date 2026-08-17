import { test } from "node:test"
import assert from "node:assert/strict"
import { setTimeout as sleepMs } from "node:timers/promises"
import { fault, isFault } from "../../core/fault.ts"
import type { Model, ModelConfig, ModelContext, ModelEvent } from "../../ports/model.ts"
import { NO_CARRIER } from "../../ports/model.ts"
import { carrier, MID_STREAM_SILENCE_MS } from "../../adapters/model/carrier.ts"

/** THE CARRIER: transport lives below the Model port — retries,
 * walls, empty-stream detection — and the machine above the port
 * consumes streams that flow, end, or fault, never hang. Witnessed
 * against scripted adapters; every hang fixture carries its own
 * abort, and fixture exhaustion is always terminal. */

const config: ModelConfig = { model: { provider: "fake", model: "fake-1" } }
const context = {} as ModelContext
const text = (t: string): ModelEvent => ({ kind: "text", delta: t })
const end: ModelEvent = { kind: "end", carry: null, usage: null }

type Attempt = Readonly<{ events?: readonly ModelEvent[]; error?: unknown; hangAfter?: boolean }>

const scripted = (attempts: Attempt[]): Model => ({
  generate: (_config, _context, signal) => {
    const attempt = attempts.shift() ?? { events: [end] } // exhaustion is TERMINAL — never a zero-event stream
    return (async function* () {
      if (attempt.error !== undefined) throw attempt.error
      yield* attempt.events ?? []
      if (attempt.hangAfter === true) {
        await new Promise<never>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("request aborted")), { once: true })
        })
      }
    })()
  },
})

const consume = async (stream: AsyncIterable<ModelEvent>): Promise<Readonly<{ events: ModelEvent[]; error?: unknown }>> => {
  const events: ModelEvent[] = []
  try {
    for await (const event of stream) events.push(event)
    return { events }
  } catch (error) {
    return { events, error }
  }
}

const walls = { silenceMs: 5_000, progressMs: 30_000 }
const wide = new AbortController()

test("transport errors before the first event retry below the port: the backoff ladder is the carrier's own, each rung stated in-stream", async () => {
  const sleeps: number[] = []
  const carried = carrier(scripted([{ error: new Error("connection reset") }, { error: new Error("connection reset") }, { events: [text("ok"), end] }]), {
    walls,
    sleep: async (ms) => {
      sleeps.push(ms)
    },
    random: () => 0,
  })
  const { events, error } = await consume(carried.generate(config, context, wide.signal))
  assert.equal(error, undefined)
  assert.deepEqual(sleeps, [500, 1000], "0.5s doubling, jitter pinned")
  const retries = events.filter((event) => event.kind === "retry")
  assert.equal(retries.length, 2, "every retry is stated in the stream — nothing is silent")
  assert.ok(events.some((event) => event.kind === "text"), "failed attempts never reached the consumer; the third stream flowed")
})

test("a deterministic model fault crosses the port untouched — no retry, the machine judges", async () => {
  const sleeps: number[] = []
  const carried = carrier(scripted([{ error: fault("model_rejected", { message: "4xx" }) }]), {
    walls,
    sleep: async (ms) => {
      sleeps.push(ms)
    },
  })
  const { error } = await consume(carried.generate(config, context, wide.signal))
  assert.ok(isFault(error) && error.fault.code === "model_rejected")
  assert.deepEqual(sleeps, [], "deterministic conduct is never retried here")
})

test("a response with zero events is a transport failure, never a lawful end — retried; a lawful stream always carries its end", async () => {
  const sleeps: number[] = []
  const carried = carrier(scripted([{ events: [] }, { events: [text("late"), end] }]), {
    walls,
    sleep: async (ms) => {
      sleeps.push(ms)
    },
    random: () => 0,
  })
  const { events, error } = await consume(carried.generate(config, context, wide.signal))
  assert.equal(error, undefined)
  assert.deepEqual(sleeps, [500])
  assert.ok(events.some((event) => event.kind === "retry" && event.fault.code === "model_empty_stream"))
  assert.ok(events.some((event) => event.kind === "text"))
})

test("a stream that failed AFTER its first event is never restarted or spliced — the terminal no_carrier crosses, the machine re-runs the pass", async () => {
  const sleeps: number[] = []
  const carried = carrier(scripted([{ events: [text("partial")], error: undefined, hangAfter: false }]), {
    walls,
    sleep: async (ms) => {
      sleeps.push(ms)
    },
  })
  // the scripted attempt yields one event then ENDS without `end` —
  // model that as a mid-stream transport death via a thrown error:
  const dying = carrier(
    {
      generate: () =>
        (async function* () {
          yield text("partial")
          throw new Error("connection reset mid-stream")
        })(),
    },
    { walls, sleep: async (ms) => void sleeps.push(ms) },
  )
  const { events, error } = await consume(dying.generate(config, context, wide.signal))
  assert.ok(isFault(error) && error.fault.code === NO_CARRIER, "one pass, one generation — no chimera splice")
  assert.equal(events.filter((event) => event.kind === "text").length, 1)
  assert.deepEqual(sleeps, [], "no retry after the first event")
  // the detail NAMES the killer — the mend depends on the cause, and a
  // bare code on a status pill once left the operator guessing
  const detail = error.fault.detail
  assert.ok(typeof detail === "object" && detail !== null)
  assert.equal((detail as { after?: string }).after, "model_transport")
  assert.ok(String((detail as { message?: string }).message).includes("mid-generation"), "a human-readable cause rides the fault")
  void carried
})

test("a mid-stream silence death names both the killer and the silence it died of", async () => {
  const stalled = carrier(scripted([{ events: [text("spoke")], hangAfter: true }]), {
    walls: { silenceMs: 5_000, progressMs: 60_000, midSilenceMs: 40 },
    sleep: async () => undefined,
  })
  const { error } = await consume(stalled.generate(config, context, wide.signal))
  assert.ok(isFault(error) && error.fault.code === NO_CARRIER)
  const detail = error.fault.detail as { after?: string; silenceMs?: number; message?: string }
  assert.equal(detail.after, "model_timeout")
  assert.equal(detail.silenceMs, 40)
  assert.ok(String(detail.message).includes("silent mid-generation"), "the cause a status pill can show whole")
})

test("Retry-After is the server's schedule — honored in both spellings, clamped past 60s to the carrier's own backoff", async () => {
  const sleeps: number[] = []
  const stated = Object.assign(new Error("429"), { headers: { get: (name: string) => (name === "retry-after-ms" ? "1234" : null) } })
  const shrug = Object.assign(new Error("429"), { headers: { get: (name: string) => (name === "retry-after" ? "3600" : null) } })
  const carried = carrier(scripted([{ error: stated }, { error: shrug }, { events: [text("ok"), end] }]), {
    walls,
    sleep: async (ms) => {
      sleeps.push(ms)
    },
    random: () => 0,
  })
  await consume(carried.generate(config, context, wide.signal))
  assert.deepEqual(sleeps, [1234, 1000], "the stated 1234ms rides; the 3600s shrug falls back to the doubling rung")
})

test("§10.11 a wedged stream escapes promptly: the wall fires, the attempt aborts, and the retry is stated — the consumer never hangs", async () => {
  const carried = carrier(scripted([{ events: [], hangAfter: true }, { events: [text("alive"), end] }]), {
    walls: { silenceMs: 40, progressMs: 10_000 },
    sleep: async () => undefined,
    random: () => 0,
  })
  const outcome = await Promise.race([consume(carried.generate(config, context, wide.signal)), sleepMs(2_000).then(() => "wedged" as const)])
  assert.notEqual(outcome, "wedged", "the fault escaped the dead read instead of hanging behind it")
  assert.ok(typeof outcome === "object" && outcome.events.some((event) => event.kind === "retry" && event.fault.code === "model_timeout"))
  assert.ok(typeof outcome === "object" && outcome.events.some((event) => event.kind === "text"))
})

test("§7.7 the pass's abort cuts every retry and every hang — a stop never waits out a backoff", async () => {
  const cut = new AbortController()
  const carried = carrier(scripted([{ events: [], hangAfter: true }]), { walls: { silenceMs: 10_000, progressMs: 10_000 }, sleep: async () => undefined })
  const running = consume(carried.generate(config, context, cut.signal))
  await sleepMs(30)
  cut.abort()
  const outcome = await Promise.race([running, sleepMs(2_000).then(() => "wedged" as const)])
  assert.notEqual(outcome, "wedged")
  assert.ok(typeof outcome === "object" && outcome.error === undefined, "an outer abort ends the stream cleanly — never reported as a stall")
})

test("§10.11 THE SPOKEN STREAM DIES FAST: a stream that spoke and stopped cuts at the mid wall; one silent from birth earns the full wall", async () => {
  assert.ok(MID_STREAM_SILENCE_MS === 120_000, "reasoning models lawfully pause mid-stream — a 20s wall once killed live thinking")
  const sleeps: number[] = []
  // spoke then stopped: the tiny mid wall fires long before the full wall
  const spoke = carrier(scripted([{ events: [text("hello")], hangAfter: true }, { events: [text("again"), end] }]), {
    walls: { silenceMs: 5_000, progressMs: 60_000, midSilenceMs: 40 },
    sleep: async (ms) => void sleeps.push(ms),
    random: () => 0,
  })
  const outcome = await Promise.race([consume(spoke.generate(config, context, wide.signal)), sleepMs(1_500).then(() => "patient" as const)])
  assert.notEqual(outcome, "patient", "a spoken stream that stops is dead NOW")
  assert.ok(typeof outcome === "object" && isFault(outcome.error) && outcome.error.fault.code === NO_CARRIER, "it had spoken — the death is terminal, never a splice")
  // silent from birth: the mid wall never applies before the first event
  const birth = new AbortController()
  const silent = carrier(scripted([{ events: [], hangAfter: true }]), {
    walls: { silenceMs: 5_000, progressMs: 60_000, midSilenceMs: 40 },
    sleep: async () => undefined,
  })
  const waited = await Promise.race([consume(silent.generate(config, context, birth.signal)), sleepMs(300).then(() => "patient" as const)])
  assert.equal(waited, "patient", "silence before the first event earns the full wall, never the mid one")
  birth.abort() // leave nothing pending
})

test("§10.22 the raised mid wall stands ALONE — a card floor above the pre-flow wall holds; min()-mixing once clamped every floor to composition's 60s", async () => {
  // The pre-flow wall (40ms) is BELOW the card's floor (250ms): the
  // clamp bug would cut the spoken stream at 40ms; the law holds the
  // wall open past a 120ms probe and still fires by the floor.
  const carded: Model = {
    generate: scripted([{ events: [text("thinking")], hangAfter: true }]).generate,
    card: async () => ({ reasoning: { stallFloorMs: 250 } }),
  }
  const carried = carrier(carded, { walls: { silenceMs: 40, progressMs: 60_000, midSilenceMs: 40 }, sleep: async () => undefined })
  const running = consume(carried.generate(config, context, wide.signal))
  const probed = await Promise.race([running, sleepMs(120).then(() => "patient" as const)])
  assert.equal(probed, "patient", "after the first event the mid wall stands alone — the pre-flow wall never clamps it")
  const outcome = await Promise.race([running, sleepMs(2_000).then(() => "wedged" as const)])
  assert.notEqual(outcome, "wedged", "the raised wall still fires — patience is bounded")
  assert.ok(typeof outcome === "object" && isFault(outcome.error) && outcome.error.fault.code === NO_CARRIER)
})

test("pre-flow patience is TERMINAL — the summed backoff schedule exhausts into no_carrier; an unquenchable retry is a known bug class in this house", async () => {
  const sleeps: number[] = []
  const carried = carrier(
    scripted([{ error: new Error("reset") }, { error: new Error("reset") }, { error: new Error("reset") }, { events: [text("never"), end] }]),
    {
      walls: { silenceMs: 5_000, progressMs: 30_000, patienceMs: 2_000 },
      sleep: async (ms) => void sleeps.push(ms),
      random: () => 0,
    },
  )
  const { events, error } = await consume(carried.generate(config, context, wide.signal))
  assert.deepEqual(sleeps, [500, 1000], "500+1000 fit the 2000ms budget; the next rung (2000) would burst it")
  assert.equal(events.filter((event) => event.kind === "retry").length, 2, "every rung that ran was stated in-stream")
  assert.ok(isFault(error) && error.fault.code === NO_CARRIER, "exhaustion is terminal, never one more rung")
  const detail = error.fault.detail as { after?: string; attempts?: number; message?: string }
  assert.equal(detail.after, "model_transport")
  assert.equal(detail.attempts, 3)
  assert.ok(String(detail.message).includes("patience"), "the fault names the wall it died on")
})

test("§10.22 the card raises the mid-stream wall per model — a reasoning family's stall floor beats the universal wall; the carrier reads a number, never a name", async () => {
  // Without a card the tiny mid wall (40ms) kills a spoken-then-silent
  // stream almost at once; the card's floor (250ms) must outlast a
  // 120ms patience probe — the same stream, the same walls, only the
  // card differs.
  const attempts: Attempt[] = [{ events: [text("thinking")], hangAfter: true }]
  const inner = scripted(attempts)
  const carded: Model = {
    generate: inner.generate,
    card: async () => ({ reasoning: { stallFloorMs: 250 } }),
  }
  const carried = carrier(carded, { walls: { silenceMs: 5_000, progressMs: 60_000, midSilenceMs: 40 }, sleep: async () => undefined })
  const running = consume(carried.generate(config, context, wide.signal))
  const probed = await Promise.race([running, sleepMs(120).then(() => "patient" as const)])
  assert.equal(probed, "patient", "the floor held the wall open past the universal 40ms")
  const outcome = await Promise.race([running, sleepMs(2_000).then(() => "wedged" as const)])
  assert.notEqual(outcome, "wedged", "the raised wall still fires — patience is bounded")
  assert.ok(typeof outcome === "object" && isFault(outcome.error) && outcome.error.fault.code === NO_CARRIER)
  // The card and the catalog cross the carrier untouched.
  const listed: Model = {
    generate: inner.generate,
    card: async () => ({ contextWindow: 7 }),
    list: async () => [{ ref: { provider: "fake", model: "fake-1" }, card: { contextWindow: 7 } }],
  }
  const wrapped = carrier(listed, { walls, sleep: async () => undefined })
  assert.equal((await wrapped.card?.({ provider: "fake", model: "fake-1" }))?.contextWindow, 7)
  assert.equal((await wrapped.list?.())?.length, 1)
})
