import { test } from "node:test"
import assert from "node:assert/strict"
import { createServer } from "node:http"
import type { IncomingMessage, ServerResponse } from "node:http"
import { isFault } from "../../core/fault.ts"
import { CODEC } from "../../core/codec.ts"
import type { Model, ModelContext, ModelEvent } from "../../ports/model.ts"

/**
 * The Model port conformance suite (§10.1): the EVENT GRAMMAR every
 * adapter must speak — text deltas, then exactly ONE terminal `end`
 * carrying the provider's stated usage; a 4xx refusal classifies
 * `model_rejected`, transport stays the wire's; the caller's signal is
 * the caller's, rethrown raw. Before this suite only OpenAiChat was
 * grammar-tested — the OpenRouter adapter could emit two `end`s or drop
 * `usage` and only production would notice.
 */
export type ModelRig = Readonly<{
  /** Construct the adapter against a local fake provider. */
  make: (baseURL: string) => Model
  provider: string
  model: string
  /** The provider's WIRE DIALECT — how the fake serves a stream, an
   * error and a hang. The LAWS are wire-neutral; only the fixtures
   * speak a vendor's shapes. Absent, the OpenAI chat dialect. */
  dialect?: WireDialect
}>

/** One provider wire's fixture speech — the suite's laws stay neutral. */
export type WireDialect = Readonly<{
  stream: (res: ServerResponse, script: Readonly<{ deltas: readonly string[]; usage: Readonly<{ input: number; output: number }> }>) => void
  error: (res: ServerResponse, status: number, message: string) => void
  /** One delta, then a hang — the abort law's fixture. */
  hang: (res: ServerResponse, delta: string) => void
}>

const OPENAI_DIALECT: WireDialect = {
  stream: (res, script) =>
    sse(res, [
      ...script.deltas.map((delta) => ({ choices: [{ delta: { content: delta } }] })),
      { choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: script.usage.input, completion_tokens: script.usage.output } },
    ]),
  error: (res, status, message) => {
    res.writeHead(status, { "content-type": "application/json" })
    res.end(JSON.stringify({ error: { message, code: status } }))
  },
  hang: (res, delta) => {
    res.writeHead(200, { "content-type": "text/event-stream" })
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: delta } }] })}\n\n`)
    // then hang — the abort must cut the read
  },
}

/** The Messages-API speech: typed SSE events, usage split across
 * message_start (input) and message_delta (output). */
export const ANTHROPIC_DIALECT: WireDialect = {
  stream: (res, script) => {
    res.writeHead(200, { "content-type": "text/event-stream" })
    const frame = (event: Readonly<{ type: string }> & Record<string, unknown>): void => {
      res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    }
    frame({ type: "message_start", message: { usage: { input_tokens: script.usage.input, output_tokens: 0 } } })
    frame({ type: "content_block_start", index: 0, content_block: { type: "text" } })
    for (const delta of script.deltas) frame({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: delta } })
    frame({ type: "content_block_stop", index: 0 })
    frame({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: script.usage.output } })
    frame({ type: "message_stop" })
    res.end()
  },
  error: (res, status, message) => {
    res.writeHead(status, { "content-type": "application/json" })
    res.end(JSON.stringify({ type: "error", error: { type: status < 500 ? "invalid_request_error" : "api_error", message } }))
  },
  hang: (res, delta) => {
    res.writeHead(200, { "content-type": "text/event-stream" })
    res.write(`event: message_start\ndata: ${JSON.stringify({ type: "message_start", message: { usage: { input_tokens: 1, output_tokens: 0 } } })}\n\n`)
    res.write(`event: content_block_start\ndata: ${JSON.stringify({ type: "content_block_start", index: 0, content_block: { type: "text" } })}\n\n`)
    res.write(`event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: delta } })}\n\n`)
    // then hang — the abort must cut the read
  },
}

type Handler = (req: IncomingMessage, res: ServerResponse) => void

const serve = async (handler: Handler): Promise<Readonly<{ url: string; close: () => Promise<void> }>> => {
  const server = createServer(handler)
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  if (address === null || typeof address === "string") throw new Error("no port")
  return {
    url: `http://127.0.0.1:${address.port}/v1`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections()
        server.close((error) => (error ? reject(error) : resolve()))
      }),
  }
}

const sse = (res: ServerResponse, chunks: readonly unknown[]): void => {
  res.writeHead(200, { "content-type": "text/event-stream" })
  for (const chunk of chunks) res.write(`data: ${JSON.stringify(chunk)}\n\n`)
  res.write("data: [DONE]\n\n")
  res.end()
}

const someId = CODEC.blockId({ type: "message", payload: null, provenance: { kind: "machine", data: null }, parents: [] })

const context: ModelContext = {
  system: [],
  window: [{ id: someId, message: { role: "user", parts: [{ kind: "text", text: "hi" }] }, projected: [{ kind: "text", text: "hi" }] }],
  brief: "",
  tools: [],
  carry: null,
}

const collect = async (events: AsyncIterable<ModelEvent>): Promise<readonly ModelEvent[]> => {
  const out: ModelEvent[] = []
  for await (const event of events) out.push(event)
  return out
}

export const runModelSuite = (name: string, rig: ModelRig): void => {
  const config = { model: { provider: rig.provider, model: rig.model } }
  const dialect = rig.dialect ?? OPENAI_DIALECT

  test(`${name} §10.1 grammar: text deltas fold in order, exactly one terminal end carries the provider usage`, async () => {
    const door = await serve((_req, res) => dialect.stream(res, { deltas: ["Hel", "lo"], usage: { input: 7, output: 2 } }))
    try {
      const events = await collect(rig.make(door.url).generate(config, context, new AbortController().signal))
      const text = events.filter((e) => e.kind === "text").map((e) => (e.kind === "text" ? e.delta : "")).join("")
      assert.equal(text, "Hello")
      const ends = events.filter((e) => e.kind === "end")
      assert.equal(ends.length, 1, "exactly one terminal end")
      assert.equal(events[events.length - 1]?.kind, "end", "end is terminal")
      const end = ends[0]
      assert.ok(end !== undefined && end.kind === "end")
      assert.deepEqual(end.usage, { input: 7, output: 2, reasoning: null })
    } finally {
      await door.close()
    }
  })

  test(`${name} §10.13 a 4xx refusal classifies model_rejected — deterministic, never the wire's retry`, async () => {
    const door = await serve((_req, res) => dialect.error(res, 400, "maximum context length exceeded"))
    try {
      await assert.rejects(
        () => collect(rig.make(door.url).generate(config, context, new AbortController().signal)),
        (e: unknown) => isFault(e) && e.fault.code === "model_rejected",
      )
    } finally {
      await door.close()
    }
  })

  test(`${name} §10.13 a 5xx stays the wire's — model_transport, retried by the ladder`, async () => {
    const door = await serve((_req, res) => dialect.error(res, 502, "bad gateway"))
    try {
      await assert.rejects(
        () => collect(rig.make(door.url).generate(config, context, new AbortController().signal)),
        (e: unknown) => isFault(e) && e.fault.code === "model_transport",
      )
    } finally {
      await door.close()
    }
  })

  test(`${name} §7.10 the caller's abort is the caller's — the stream ends or rethrows raw, never dressed as a machine fault`, async () => {
    const abort = new AbortController()
    const door = await serve((_req, res) => dialect.hang(res, "one "))
    try {
      let sawText = false
      try {
        for await (const event of rig.make(door.url).generate(config, context, abort.signal)) {
          if (event.kind === "text") {
            sawText = true
            abort.abort()
          }
        }
      } catch (error) {
        // the SDK's own abort error is lawful; a machine fault is the lie
        // walls.ts guards against — the caller checks its own signal.
        assert.ok(!isFault(error), "an abort must never classify as a provider fault")
      }
      assert.ok(sawText, "the stream spoke before the abort")
    } finally {
      await door.close()
    }
  })
}
