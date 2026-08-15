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
}>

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

  test(`${name} §10.1 grammar: text deltas fold in order, exactly one terminal end carries the provider usage`, async () => {
    const door = await serve((_req, res) =>
      sse(res, [
        { choices: [{ delta: { content: "Hel" } }] },
        { choices: [{ delta: { content: "lo" } }] },
        { choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 7, completion_tokens: 2 } },
      ]),
    )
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
    const door = await serve((_req, res) => {
      res.writeHead(400, { "content-type": "application/json" })
      res.end(JSON.stringify({ error: { message: "maximum context length exceeded", code: 400 } }))
    })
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
    const door = await serve((_req, res) => {
      res.writeHead(502, { "content-type": "application/json" })
      res.end(JSON.stringify({ error: { message: "bad gateway" } }))
    })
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
    const door = await serve((_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" })
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "one " } }] })}\n\n`)
      // then hang — the abort must cut the read
    })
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
