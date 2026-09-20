import assert from "node:assert/strict"
import OpenAI from "openai"
import test from "node:test"
import { ResponsesModel } from "../adapters/models/responses/responses-model.ts"
import type { GenerationProgress, Context } from "../model.ts"
import { ModelUnavailable, REASONING_WALL_REASON, REASONING_WALL_CAUSE } from "../model.ts"
import { LogConfig, Logger } from "../utils/log.ts"

const context: Context = { request: "r", system: "S", messages: [{ role: "user", content: [{ kind: "text", text: "hi" }] }], tools: [], addresses: [] }
const frame = (event: Record<string, unknown>): string => `event: ${String(event["type"])}\ndata: ${JSON.stringify(event)}\n\n`
const created = frame({ type: "response.created", sequence_number: 0, response: { id: "resp_1", object: "response", status: "in_progress", output: [] } })
const reasoningAdded = frame({ type: "response.output_item.added", output_index: 0, sequence_number: 1, item: { id: "rs_1", type: "reasoning", status: "in_progress", summary: [] } })
const delta = (n: number): string => frame({ type: "response.reasoning_text.delta", output_index: 0, item_id: "rs_1", content_index: 0, sequence_number: n, delta: "x".repeat(100) })
const modelOptions = (fetch: typeof globalThis.fetch, reasoningWall: number) =>
  ({ provider: "openrouter" as const, key: "fixture", model: "fixture-model", maxOutput: 4096, maxRequestBytes: 100_000, maxAttempts: 1, timeoutMs: 1000, reasoningWall, fetch })

test("streaming preserves HTTP refusals and retries only transient statuses", async () => {
  for (const status of [400, 401, 403, 422, 429, 503]) {
    let attempts = 0
    const fetch: typeof globalThis.fetch = async () => {
      attempts += 1
      return new Response(JSON.stringify({ error: { message: "Rejected request", code: "fixture_error", param: "input" } }), {
        status, headers: { "content-type": "application/json", "x-request-id": "fixture-request" },
      })
    }
    await assert.rejects(new ResponsesModel({ ...modelOptions(fetch, 1000), maxAttempts: 2 }).generate(context), raised => {
      // A refusal reaches the caller as it is; an exhausted transient retry is the stable "unavailable" with the raw refusal as its cause.
      const error = raised instanceof ModelUnavailable ? raised.cause : raised
      assert.equal(raised instanceof ModelUnavailable, [429, 503].includes(status), `status ${status}`)
      assert.ok(error instanceof OpenAI.APIError)
      assert.equal(error.status, status)
      assert.equal(error.code, "fixture_error")
      assert.equal(error.param, "input")
      assert.equal(error.requestID, "fixture-request")
      assert.match(error.message, /Rejected request/)
      return true
    })
    assert.equal(attempts, status === 429 || status === 503 ? 2 : 1)
  }
})

test("local stream processing failures are not converted into connection retries", async () => {
  let attempts = 0
  const fetch: typeof globalThis.fetch = async () => {
    attempts += 1
    return new Response(frame({ type: "response.output_text.delta", output_index: 0, content_index: 0, delta: null }), { headers: { "content-type": "text/event-stream" } })
  }
  await assert.rejects(new ResponsesModel({ ...modelOptions(fetch, 1000), maxAttempts: 3 }).generate(context), TypeError)
  assert.equal(attempts, 1)
})

test("empty call headers cannot disarm the reasoning wall", async () => {
  let sent = false
  const fetch: typeof globalThis.fetch = async () => new Response(new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent) return new Promise(() => undefined)
      sent = true
      controller.enqueue(new TextEncoder().encode(created + frame({ type: "response.output_item.added", output_index: 0, item: { type: "function_call", call_id: "call", name: "store", arguments: "", status: "in_progress" } })))
    },
  }), { headers: { "content-type": "text/event-stream" } })
  const generation = await new ResponsesModel({ ...modelOptions(fetch, 1000), streamIdleMs: 1000 }).generate(context, undefined, { reasoningWallMs: 60, generationWallMs: 500 })
  assert.equal(generation.cause, "reasoning_wall")
  assert.equal(generation.items.length, 0)
})

test("the idle wall retains partial arguments, while substantive progress resets it and cancellation wins", async () => {
  for (const mode of ["stall", "progress", "cancel"] as const) {
    let sequence = 0
    let closed = false
    const cancellation = new AbortController()
    const call = { type: "function_call", call_id: "call", id: "fc", name: "store", arguments: "", status: "in_progress" }
    const chunks = ['{"value":"', "a", "b", "c", '"}']
    const fetch: typeof globalThis.fetch = async () => new Response(new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (closed) return
        if (sequence === 0) {
          sequence += 1
          controller.enqueue(new TextEncoder().encode(created + frame({ type: "response.output_item.added", output_index: 0, item: call }) + frame({ type: "response.function_call_arguments.delta", output_index: 0, delta: chunks[0] })))
          if (mode === "cancel") cancellation.abort(new Error("caller ended"))
          return
        }
        if (mode !== "progress") return new Promise(() => undefined)
        await new Promise(resolve => setTimeout(resolve, 30))
        if (closed) return
        const event = sequence < chunks.length
          ? { type: "response.function_call_arguments.delta", output_index: 0, delta: chunks[sequence++] }
          : { type: "response.completed", response: { status: "completed", output: [{ ...call, arguments: chunks.join(""), status: "completed" }] } }
        controller.enqueue(new TextEncoder().encode(frame(event)))
        if (sequence === chunks.length && event.type === "response.completed") controller.close()
      },
      cancel() { closed = true },
    }), { headers: { "content-type": "text/event-stream" } })
    const run = new ResponsesModel({ ...modelOptions(fetch, 1000), streamIdleMs: 100 }).generate(context, cancellation.signal, { reasoningWallMs: 500, generationWallMs: 1500 })
    if (mode === "cancel") { await assert.rejects(run); continue }
    const generation = await run
    if (mode === "stall") {
      assert.equal(generation.cause, "stream_idle")
      assert.equal(generation.items.length, 0)
      assert.ok(generation.draft !== undefined && new TextDecoder().decode(generation.draft).includes("keptBytes"))
    } else {
      assert.equal(generation.finishReason, "tool")
      assert.deepEqual(generation.items, [{ kind: "call", tool: "store", arguments: { value: "abc" } }])
    }
  }
})

test("the idle wall is the wire's silence: a provider that writes behind keep-alives is the generation wall's to bound, a wire with no byte is cut, and the warn line tells the two apart", async () => {
  // Phone 2026-09-19T22:03Z to 22:15Z: four generations cut as stream_idle at 62.6 to 65.6 s while OpenRouter's
  // minimax-m3 wrote a tool argument, sending no event until the call was whole and a comment line every 0.42 s. The
  // times here are that stream's at 1:500: a 100 ms idle bound for 60 s, 350 ms of keep-alives for a silence of 70 s.
  const call = { type: "function_call", call_id: "call", id: "fc", name: "store", arguments: '{"value":"whole"}', status: "completed" }
  const whole = created + frame({ type: "response.output_item.added", output_index: 0, item: { ...call, arguments: "", status: "in_progress" } }) + frame({ type: "response.function_call_arguments.delta", output_index: 0, delta: call.arguments })
    + frame({ type: "response.output_item.done", output_index: 0, item: call }) + frame({ type: "response.completed", response: { id: "resp_1", status: "completed", output: [call] } })
  const encoder = new TextEncoder()
  for (const mode of ["writer", "walled writer", "dead wire"] as const) {
    const lines: Record<string, unknown>[] = []
    const log = new Logger("model", new LogConfig("warn"), { write: (line) => { lines.push(JSON.parse(line) as Record<string, unknown>) } })
    const began = performance.now()
    let closed = false
    let sent = false
    const fetch: typeof globalThis.fetch = async () => new Response(new ReadableStream<Uint8Array>({
      async pull(controller) {
        // A dead wire: one event, then not a byte.
        if (mode === "dead wire") { if (sent) return new Promise(() => undefined); sent = true; controller.enqueue(encoder.encode(created)); return }
        await new Promise(resolve => setTimeout(resolve, 20))
        if (closed) return
        if (mode === "writer" && performance.now() - began > 350) { controller.enqueue(encoder.encode(whole)); controller.close(); return }
        controller.enqueue(encoder.encode(": OPENROUTER PROCESSING\n\n"))
      },
      cancel() { closed = true },
    }), { headers: { "content-type": "text/event-stream" } })
    const generation = await new ResponsesModel({ ...modelOptions(fetch, 1000), streamIdleMs: 100, log }).generate(context, undefined, mode === "walled writer" ? { generationWallMs: 300 } : undefined)
    const elapsed = performance.now() - began
    const walls = lines.filter(line => line["event"] === "model.generation.wall").map(line => ({ level: line["level"], ...(line["data"] as Record<string, unknown>) })) as Record<string, unknown>[]
    if (mode === "writer") {
      assert.equal(generation.finishReason, "tool", "three idle bounds of keep-alives and the call arrives whole")
      assert.deepEqual(generation.items, [{ kind: "call", tool: "store", arguments: { value: "whole" } }])
      assert.equal(walls.length, 0)
    } else if (mode === "walled writer") {
      assert.equal(generation.cause, "generation_wall", "a writer that never delivers is the total wall's, never the idle wall's")
      assert.ok(elapsed >= 290, `cut at the generation wall, not at the idle bound before it: ${Math.round(elapsed)} ms`)
      assert.equal(walls.length, 1)
      assert.equal(walls[0]!["level"], "warn")
      assert.equal(walls[0]!["events"], 0, "no event came")
      assert.ok(Number(walls[0]!["chunks"]) >= 5, `and the wire was alive: ${String(walls[0]!["chunks"])} chunks`)
    } else {
      assert.equal(generation.cause, "stream_idle")
      assert.ok(elapsed >= 90 && elapsed < 1000, `cut at the idle bound: ${Math.round(elapsed)} ms`)
      assert.equal(walls.length, 1)
      assert.equal(walls[0]!["level"], "warn")
      assert.deepEqual({ cause: walls[0]!["cause"], events: walls[0]!["events"], chunks: walls[0]!["chunks"], lastEvent: walls[0]!["lastEvent"] }, { cause: "stream_idle", events: 1, chunks: 1, lastEvent: "response.created" })
      assert.ok(Number(walls[0]!["maxGapMs"]) >= 90, `the longest gap is the silence that cut it: ${String(walls[0]!["maxGapMs"])}`)
    }
  }
})

test("the reasoning wall ends a streamed spiral in flight: an empty limited generation, the request aborted", async () => {
  let signal: AbortSignal | null | undefined
  let cancelled = false
  let sent = 0
  const encoder = new TextEncoder()
  const fetch: typeof globalThis.fetch = async (_url, init) => {
    signal = init?.signal
    assert.equal((JSON.parse(init!.body as string) as { stream?: boolean }).stream, true, "under a wall the generation streams")
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 1
        controller.enqueue(encoder.encode(sent === 1 ? created + reasoningAdded : delta(sent)))
      },
      cancel() { cancelled = true },
    })
    return new Response(body, { headers: { "content-type": "text/event-stream" } })
  }
  const generation = await new ResponsesModel(modelOptions(fetch, 1000)).generate(context)
  assert.deepEqual({ ...generation, hidden: undefined }, { items: [], finishReason: "limit", limit: REASONING_WALL_REASON, cause: REASONING_WALL_CAUSE, hidden: undefined })
  assert.ok(typeof generation.hidden === "string" && generation.hidden.length > 0, "the reasoning that streamed before the wall rests as data")
  assert.ok(sent >= 11 && sent < 40, `the stream stopped at the wall, not at the ceiling: ${sent} frames`)
  assert.equal(signal?.aborted, true)
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(cancelled, true, "the body is released")
})

test("under the wall a streamed generation is read whole from its final event by the one codec", async () => {
  const message = { id: "msg_1", type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: "done", annotations: [] }] }
  const response = { id: "resp_2", object: "response", status: "completed", output: [{ id: "rs_1", type: "reasoning", summary: [] }, message], usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } }
  const body = created + reasoningAdded + delta(2) + delta(3) + frame({ type: "response.output_item.added", output_index: 1, sequence_number: 4, item: message }) + frame({ type: "response.completed", sequence_number: 5, response })
  const fetch: typeof globalThis.fetch = async () => new Response(body, { headers: { "content-type": "text/event-stream" } })
  const generation = await new ResponsesModel(modelOptions(fetch, 1000)).generate(context)
  assert.equal(generation.finishReason, "stop")
  assert.deepEqual(generation.items, [{ kind: "text", text: "done" }])
})

test("without a wall the generation is one response and never streams", async () => {
  const fetch: typeof globalThis.fetch = async (_url, init) => {
    assert.equal((JSON.parse(init!.body as string) as { stream?: boolean }).stream, undefined)
    return new Response(JSON.stringify({ id: "resp_3", status: "completed", output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "plain" }] }] }), { headers: { "content-type": "application/json" } })
  }
  const { reasoningWall: _wall, ...plain } = modelOptions(fetch, 1)
  const generation = await new ResponsesModel(plain).generate(context)
  assert.deepEqual(generation.items, [{ kind: "text", text: "plain" }])
})

test("a stream that ends before its final event is a broken connection the retry loop outlives", async () => {
  const message = { id: "msg_1", type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: "whole", annotations: [] }] }
  const response = { id: "resp_4", object: "response", status: "completed", output: [message], usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } }
  const whole = created + frame({ type: "response.output_item.added", output_index: 0, sequence_number: 1, item: message }) + frame({ type: "response.completed", sequence_number: 2, response })
  const bodies = [whole.slice(0, whole.length - 40), created + reasoningAdded, whole]
  let attempts = 0
  const fetch: typeof globalThis.fetch = async () => new Response(bodies[attempts++], { headers: { "content-type": "text/event-stream" } })
  const generation = await new ResponsesModel({ ...modelOptions(fetch, 1000), maxAttempts: 3 }).generate(context)
  assert.equal(attempts, 3, "a body cut inside its final event and a body cut at an event boundary are each retried")
  assert.deepEqual(generation.items, [{ kind: "text", text: "whole" }])
  await assert.rejects(new ResponsesModel({ ...modelOptions(async () => new Response(created, { headers: { "content-type": "text/event-stream" } }), 1000), maxAttempts: 1 }).generate(context),
    error => error instanceof ModelUnavailable && /stream ended before its final event/.test(String((error.cause as Error).message)))
})

test("the wall in the budget's unit: a hidden stream past reasoningWallMs with nothing visible ends as the same empty limited generation", async () => {
  let cancelled = false
  let sent = 0
  const encoder = new TextEncoder()
  const fetch: typeof globalThis.fetch = async (_url, init) => {
    assert.equal((JSON.parse(init!.body as string) as { stream?: boolean }).stream, true, "a time wall streams like a character wall")
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        sent += 1
        await new Promise((resolve) => setTimeout(resolve, 25))
        controller.enqueue(encoder.encode(sent === 1 ? created + reasoningAdded : delta(sent)))
      },
      cancel() { cancelled = true },
    })
    return new Response(body, { headers: { "content-type": "text/event-stream" } })
  }
  const { reasoningWall: _wall, ...plain } = modelOptions(fetch, 1)
  const began = performance.now()
  const generation = await new ResponsesModel(plain).generate(context, undefined, { reasoningWallMs: 120 })
  assert.deepEqual({ ...generation, hidden: undefined }, { items: [], finishReason: "limit", limit: REASONING_WALL_REASON, cause: REASONING_WALL_CAUSE, hidden: undefined })
  assert.ok(typeof generation.hidden === "string" && generation.hidden.length > 0, "the reasoning that streamed before the wall rests as data")
  assert.ok(performance.now() - began < 2000 && sent < 40, `the stream stopped at the time wall: ${sent} frames`)
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(cancelled, true, "the body is released")
})

test("one wall: under a clock the character wall does not bind, the clock's share alone walls hidden reasoning", async () => {
  const message = { id: "msg_1", type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: "done", annotations: [] }] }
  const response = { id: "resp_4", object: "response", status: "completed", output: [{ id: "rs_1", type: "reasoning", summary: [] }, message], usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } }
  let body = created + reasoningAdded
  for (let n = 2; n < 32; n += 1) body += delta(n)
  body += frame({ type: "response.output_item.added", output_index: 1, sequence_number: 40, item: message }) + frame({ type: "response.completed", sequence_number: 41, response })
  const fetch: typeof globalThis.fetch = async () => new Response(body, { headers: { "content-type": "text/event-stream" } })
  // 3000 hidden characters against a character wall of 1000: under a clock the character wall is not consulted
  const generation = await new ResponsesModel(modelOptions(fetch, 1000)).generate(context, undefined, { reasoningWallMs: 5000 })
  assert.equal(generation.finishReason, "stop", "the clock's share is the one wall")
  assert.deepEqual(generation.items, [{ kind: "text", text: "done" }])
})

test("the generation ends before the reserve: a stream past generationWallMs is cut whole, visible words and all", async () => {
  const message = { id: "msg_1", type: "message", role: "assistant", status: "in_progress", content: [] }
  const encoder = new TextEncoder()
  let sent = 0
  let closed = false
  const fetch: typeof globalThis.fetch = async () => new Response(new ReadableStream<Uint8Array>({
    pull(controller) {
      sent += 1
      const event = sent === 1
        ? created + frame({ type: "response.output_item.added", output_index: 0, sequence_number: 1, item: message })
        : frame({ type: "response.output_text.delta", output_index: 0, item_id: "msg_1", content_index: 0, sequence_number: sent, delta: "words ".repeat(20) })
      return new Promise((resolve) => setTimeout(() => { if (!closed) controller.enqueue(encoder.encode(event)); resolve() }, 5))
    },
    cancel() { closed = true },
  }), { headers: { "content-type": "text/event-stream" } })
  const { reasoningWall: _wall, ...plain } = modelOptions(fetch, 1)
  const generation = await new ResponsesModel(plain).generate(context, undefined, { reasoningWallMs: 10_000, generationWallMs: 120 })
  assert.equal(generation.finishReason, "limit")
  assert.match(generation.limit!, /the clock's reserve cut this generation whole/)
  assert.ok(sent >= 3 && sent < 200, `the visible stream stopped at the wall: ${sent} frames`)
})

test("the walls are clocks: a stream that shows nothing at all is walled at reasoningWallMs like a hidden spiral, the request aborted", async () => {
  let cancelled = false
  let pulled = 0
  const fetch: typeof globalThis.fetch = async () => new Response(new ReadableStream<Uint8Array>({
    pull() { pulled += 1; return new Promise(() => undefined) },
    cancel() { cancelled = true },
  }), { headers: { "content-type": "text/event-stream" } })
  const { reasoningWall: _wall, ...plain } = modelOptions(fetch, 1)
  const began = performance.now()
  const generation = await new ResponsesModel(plain).generate(context, undefined, { reasoningWallMs: 100 })
  assert.deepEqual(generation, { items: [], finishReason: "limit", limit: REASONING_WALL_REASON, cause: REASONING_WALL_CAUSE }, "silence is nothing visible: the same empty limited generation, with no reasoning to keep")
  assert.ok(performance.now() - began < 2000, "the wall fell at its time, no event needed")
  assert.equal(pulled, 1)
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(cancelled, true, "the body is released")
})

test("the walls cover the request's headers: a provider that never answers is walled at reasoningWallMs", async () => {
  const fetch: typeof globalThis.fetch = (_url, init) => new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))))
  const { reasoningWall: _wall, ...plain } = modelOptions(fetch, 1)
  const began = performance.now()
  const generation = await new ResponsesModel(plain).generate(context, undefined, { reasoningWallMs: 100 })
  assert.deepEqual(generation, { items: [], finishReason: "limit", limit: REASONING_WALL_REASON, cause: REASONING_WALL_CAUSE })
  assert.ok(performance.now() - began < 2000, "the wall fell before any header arrived")
})

test("the generation wall is a clock too: visible words then silence are cut whole at generationWallMs with the words kept", async () => {
  const message = { id: "msg_1", type: "message", role: "assistant", status: "in_progress", content: [] }
  const encoder = new TextEncoder()
  let sent = 0
  const fetch: typeof globalThis.fetch = async () => new Response(new ReadableStream<Uint8Array>({
    pull(controller) {
      sent += 1
      if (sent === 1) { controller.enqueue(encoder.encode(created + frame({ type: "response.output_item.added", output_index: 0, sequence_number: 1, item: message }) + frame({ type: "response.output_item.done", output_index: 0, sequence_number: 2, item: { ...message, status: "completed", content: [{ type: "output_text", text: "so far", annotations: [] }] } }))); return undefined }
      return new Promise(() => undefined)
    },
  }), { headers: { "content-type": "text/event-stream" } })
  const { reasoningWall: _wall, ...plain } = modelOptions(fetch, 1)
  const began = performance.now()
  const generation = await new ResponsesModel(plain).generate(context, undefined, { reasoningWallMs: 50, generationWallMs: 150 })
  assert.equal(generation.finishReason, "limit")
  assert.match(generation.limit!, /the clock's reserve cut this generation whole/)
  assert.deepEqual(generation.items, [{ kind: "text", text: "so far" }], "the words done before the silence are the generation's")
  assert.ok(performance.now() - began < 2000)
})

test("the attempts of one generation share its clocks: a retry after a broken stream is walled at what the wall has left", async () => {
  const encoder = new TextEncoder()
  let attempts = 0
  const fetch: typeof globalThis.fetch = async () => {
    attempts += 1
    if (attempts === 1) return new Response(new ReadableStream<Uint8Array>({
      pull(controller) { return new Promise((resolve) => setTimeout(() => { controller.enqueue(encoder.encode(created + reasoningAdded + delta(2))); setTimeout(() => { controller.error(new Error("reset")); resolve() }, 60) }, 5)) },
    }), { headers: { "content-type": "text/event-stream" } })
    return new Response(new ReadableStream<Uint8Array>({ pull() { return new Promise(() => undefined) } }), { headers: { "content-type": "text/event-stream" } })
  }
  const { reasoningWall: _wall, ...plain } = modelOptions(fetch, 1)
  const began = performance.now()
  const generation = await new ResponsesModel({ ...plain, maxAttempts: 3 }).generate(context, undefined, { reasoningWallMs: 150 })
  assert.equal(attempts, 2, "the broken stream was retried once")
  assert.deepEqual(generation, { items: [], finishReason: "limit", limit: REASONING_WALL_REASON, cause: REASONING_WALL_CAUSE })
  const elapsed = performance.now() - began
  assert.ok(elapsed >= 140 && elapsed < 1000, `one wall for the generation, not one per attempt: ${Math.round(elapsed)} ms`)
})

test("the stream's progress is measured for the folds: the wait for its first event, its longest silence and the visible characters it delivered", async () => {
  const lines: Record<string, unknown>[] = []
  const log = new Logger("model", new LogConfig("debug"), { write: (line) => { lines.push(JSON.parse(line) as Record<string, unknown>) } })
  const ends = () => lines.filter((line) => line["event"] === "model.stream.end").map((line) => line["data"] as Record<string, unknown>)
  // A silent stream: no first event, the silence is the whole wall, nothing visible.
  const silent: typeof globalThis.fetch = async () => new Response(new ReadableStream<Uint8Array>({ pull() { return new Promise(() => undefined) } }), { headers: { "content-type": "text/event-stream" } })
  const { reasoningWall: _wall, ...plain } = modelOptions(silent, 1)
  await new ResponsesModel({ ...plain, log }).generate(context, undefined, { reasoningWallMs: 100 })
  const stalled = ends().at(-1)!
  assert.equal(stalled["end"], "reasoning_wall")
  assert.equal(stalled["firstEventMs"], undefined, "no event arrived")
  assert.ok(Number(stalled["maxGapMs"]) >= 90, `the silence is the wall's length: ${String(stalled["maxGapMs"])}`)
  assert.equal(stalled["visibleChars"], 0)
  // A stream that speaks: the first event's wait and the visible characters are counted.
  const message = { id: "msg_1", type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: "done", annotations: [] }] }
  const response = { id: "resp_2", object: "response", status: "completed", output: [message], usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } }
  const body = created + frame({ type: "response.output_item.added", output_index: 0, sequence_number: 1, item: { ...message, status: "in_progress", content: [] } }) + frame({ type: "response.output_text.delta", output_index: 0, item_id: "msg_1", content_index: 0, sequence_number: 2, delta: "done" }) + frame({ type: "response.completed", sequence_number: 3, response })
  const speaking: typeof globalThis.fetch = async () => new Response(body, { headers: { "content-type": "text/event-stream" } })
  await new ResponsesModel({ ...plain, fetch: speaking, log }).generate(context, undefined, { reasoningWallMs: 1000 })
  const spoke = ends().at(-1)!
  assert.equal(spoke["end"], "response.completed")
  assert.ok(typeof spoke["firstEventMs"] === "number" && Number(spoke["firstEventMs"]) >= 0)
  assert.equal(spoke["visibleChars"], 4, "the visible characters delivered")
  assert.ok(typeof spoke["maxGapMs"] === "number")
})

test("the assembled text is the concatenation of the provider's text deltas, byte for byte: whole from the final event, and at a wall's cut from the deltas themselves", async () => {
  // Living-model eval 2026-09-20: 7 of 53 endings lost or glued their first word. Probed the same day, 22 raw streams
  // beside the assembled text: the adapter dropped and joined nothing; the router files the reply's first token under
  // reasoning and trims the space that followed it (reasoning "...requested.Let", text deltas "me create", " a", ...).
  // This pins the adapter's half: a leading space, a space at a segment's join, a newline and the first delta after a
  // reasoning block all arrive as they were sent.
  const deltas = ["Here", " are", "  two", "\n", " lines ", "and", " a tail "]
  const words = deltas.join("")
  const message = { id: "msg_1", type: "message", role: "assistant", status: "in_progress", content: [] }
  const head = created + reasoningAdded + delta(2) + frame({ type: "response.output_item.done", output_index: 0, sequence_number: 3, item: { id: "rs_1", type: "reasoning", status: "completed", summary: [], content: [{ type: "reasoning_text", text: "I should answer in two lines." }] } })
    + frame({ type: "response.output_item.added", output_index: 1, sequence_number: 4, item: message })
    + deltas.map((text, at) => frame({ type: "response.output_text.delta", output_index: 1, item_id: "msg_1", content_index: 0, sequence_number: 5 + at, delta: text })).join("")
  const done = { ...message, status: "completed", content: [{ type: "output_text", text: words, annotations: [] }] }
  const whole: typeof globalThis.fetch = async () => new Response(head + frame({ type: "response.completed", sequence_number: 20, response: { id: "resp_1", object: "response", status: "completed", output: [{ id: "rs_1", type: "reasoning", summary: [] }, done] } }), { headers: { "content-type": "text/event-stream" } })
  assert.deepEqual((await new ResponsesModel(modelOptions(whole, 100_000)).generate(context)).items, [{ kind: "text", text: words }])
  const encoder = new TextEncoder()
  let sent = 0
  const silent: typeof globalThis.fetch = async () => new Response(new ReadableStream<Uint8Array>({ pull(controller) { if (++sent === 1) { controller.enqueue(encoder.encode(head)); return undefined } return new Promise(() => undefined) } }), { headers: { "content-type": "text/event-stream" } })
  const { reasoningWall: _wall, ...plain } = modelOptions(silent, 1)
  const cut = await new ResponsesModel(plain).generate(context, undefined, { reasoningWallMs: 50, generationWallMs: 150 })
  assert.equal(cut.finishReason, "limit")
  assert.deepEqual(cut.items, [{ kind: "text", text: words }], "a message in flight at the cut is its deltas, joined as they came")
})

test("progress exposes forming calls but no raw prose or echoed address labels", async () => {
  // Phone 2026-09-20: a call whose argument, a whole file, took two minutes to write showed a typing indicator alone.
  const note = { type: "message", id: "msg", role: "assistant", status: "in_progress", content: [] }
  const call = { type: "function_call", call_id: "call", id: "fc", name: "any_tool_at_all", arguments: "", status: "in_progress" }
  const argument = `{"path":"site/index.html","content":"${"x".repeat(900)}"}`
  const done = { ...call, arguments: argument, status: "completed" }
  const words = "[address=sha256:0123456789ab]\nWriting the page now."
  const said = { ...note, status: "completed", content: [{ type: "output_text", text: words, annotations: [] }] }
  const body = created + frame({ type: "response.reasoning_text.delta", output_index: 0, content_index: 0, delta: "thinking it over" })
    + frame({ type: "response.output_item.added", output_index: 1, item: note })
    + [...words].map(delta => frame({ type: "response.output_text.delta", output_index: 1, content_index: 0, delta })).join("")
    + frame({ type: "response.output_item.done", output_index: 1, item: said }) + frame({ type: "response.output_item.added", output_index: 2, item: call })
    + frame({ type: "response.function_call_arguments.delta", output_index: 2, delta: argument.slice(0, 40) }) + frame({ type: "response.function_call_arguments.delta", output_index: 2, delta: argument.slice(40) })
    + frame({ type: "response.output_item.done", output_index: 2, item: done }) + frame({ type: "response.completed", response: { id: "resp_1", status: "completed", output: [said, done] } })
  const fetch: typeof globalThis.fetch = async () => new Response(body, { headers: { "content-type": "text/event-stream" } })
  const told: GenerationProgress[] = []
  const generation = await new ResponsesModel({ ...modelOptions(fetch, 1000), streamIdleMs: 1000 }).generate(context, undefined, { progress: progress => { told.push(progress); throw new Error("a watcher's fault is its own") } })
  assert.equal(generation.finishReason, "tool")
  assert.deepEqual(told[0], { thinking: 16, calls: [] }, "reasoning is told as hidden characters and nothing of it")
  const named = told.find(progress => progress.calls.length === 1)!
  assert.deepEqual(named, { thinking: 16, calls: [{ tool: "any_tool_at_all", chars: 0, head: "" }] }, "the call is told the moment the stream names it")
  const last = told.at(-1)!
  assert.deepEqual([last.calls[0]!.chars, last.calls[0]!.head.length, last.calls[0]!.head.startsWith('{"path":"site/index.html"')], [argument.length, 300, true], "the argument's size grows and its head stays bounded")
  assert.ok(told.every(progress => !Object.hasOwn(progress, "text")), "neither complete nor partial echoed labels enter progress, even beside calls")
  assert.deepEqual(generation.items[0], { kind: "text", text: words }, "prose reaches the processor's admission boundary through the generation alone")
})
