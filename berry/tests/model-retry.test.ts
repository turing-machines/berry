import assert from "node:assert/strict"
import { readFileSync, readdirSync } from "node:fs"
import { join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import test from "node:test"
import { AnthropicModel } from "../adapters/models/anthropic/anthropic-model.ts"
import { ResponsesModel } from "../adapters/models/responses/responses-model.ts"
import { ClassifierModel } from "../adapters/models/systemone/classifier-model.ts"
import { ModelUnavailable, classifierQuestions, type Context } from "../model.ts"
import { LogConfig, Logger } from "../utils/log.ts"
import { parseJson } from "../utils/parse-json.cjs"
import { RetryBackoff, brokenTransport, retried, statusReason, type RetryClock, type RetryFailure, type RetryPolicy } from "../adapters/models/responses/retry-backoff.ts"

/** A clock the test moves: a sleep ends when time is taken to its deadline, never by itself. */
class ScriptedClock implements RetryClock {
  t = 0
  readonly #pending = new Set<{ at: number; end: () => void }>()
  readonly now = (): number => this.t
  readonly sleep = (ms: number, signal?: AbortSignal): Promise<void> => new Promise((resolve, reject) => {
    if (signal?.aborted === true) { reject(signal.reason); return }
    const entry = { at: this.t + ms, end: resolve }
    this.#pending.add(entry)
    signal?.addEventListener("abort", () => { this.#pending.delete(entry); reject(signal.reason) }, { once: true })
  })
  get pending(): number { return this.#pending.size }
  /** Time jumps to the earliest deadline and that sleep ends; false when nothing sleeps. */
  next(): boolean {
    const [first] = [...this.#pending].sort((a, b) => a.at - b.at)
    if (first === undefined) return false
    this.#pending.delete(first)
    this.t = Math.max(this.t, first.at)
    first.end()
    return true
  }
}

/** Every promise chain queued so far runs before the next macrotask. */
const settle = (): Promise<void> => new Promise(resolve => setImmediate(resolve))

/** Runs the work to its end, taking time to the next deadline whenever the work only waits. */
const drive = async <T>(clock: ScriptedClock, work: Promise<T>): Promise<T> => {
  let ended = false
  const guarded = work.finally(() => { ended = true })
  guarded.catch(() => undefined)
  for (;;) {
    await settle()
    if (ended) return guarded
    if (!clock.next()) throw new Error("the work has not ended and nothing sleeps")
  }
}

class Refused extends Error {
  readonly status: number
  readonly headers: Headers
  constructor(status: number, headers: Record<string, string> = {}) { super(`refused (${status})`); this.status = status; this.headers = new Headers(headers) }
}
const reset = (): Error => new TypeError("fetch failed", { cause: Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }) })
const failure = (error: unknown): RetryFailure | undefined => {
  if (error instanceof Refused) { const reason = statusReason(error.status); return reason === undefined ? undefined : { reason, headers: error.headers } }
  return brokenTransport(error) ? { reason: "connection" } : undefined
}

type Seen = { event: string; data: Record<string, unknown> }
const fixture = (extra: Partial<RetryPolicy> = {}) => {
  const clock = new ScriptedClock()
  const seen: Seen[] = []
  const policy: RetryPolicy = { maxAttempts: 4, failure, log: { warn: (event, data) => { seen.push({ event, data: data as Record<string, unknown> }) } }, backoff: new RetryBackoff(() => 1), clock, ...extra }
  return { clock, seen, policy }
}

test("a rate limit is waited out by the provider's Retry-After, a server fault and a reset connection by the backoff, and each retry is observed in one shape", async () => {
  const { clock, seen, policy } = fixture()
  const script: Array<Error | string> = [new Refused(429, { "retry-after": "2" }), new Refused(503), reset(), "answer"]
  const attempts: number[] = []
  const answer = await drive(clock, retried(async n => {
    attempts.push(n)
    const step = script.shift()!
    clock.t += 100
    if (step instanceof Error) throw step
    return step
  }, policy))
  assert.equal(answer, "answer")
  assert.deepEqual(attempts, [1, 2, 3, 4])
  assert.deepEqual(seen, [
    { event: "model.retry", data: { attempt: 1, maxAttempts: 4, reason: "rate", waitMs: 2000, elapsedMs: 100, patienceMs: Infinity } },
    { event: "model.retry", data: { attempt: 2, maxAttempts: 4, reason: "server", waitMs: 1000, elapsedMs: 2200, patienceMs: Infinity } },
    { event: "model.retry", data: { attempt: 3, maxAttempts: 4, reason: "connection", waitMs: 2000, elapsedMs: 3300, patienceMs: Infinity } },
  ])
  assert.equal(clock.t, 5400, "the waits were slept, none skipped and none doubled")
  assert.equal(clock.pending, 0)
})

test("an attempt past its clock is a timeout, retried like any failure of the road; the next attempt rides a fresh clock", async () => {
  const { clock, seen, policy } = fixture({ timeoutMs: 4000 })
  const signals: AbortSignal[] = []
  const answer = await drive(clock, retried((n, signal) => {
    signals.push(signal)
    if (n === 2) return Promise.resolve("late but whole")
    return new Promise<string>((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }))
  }, policy))
  assert.equal(answer, "late but whole")
  assert.equal((signals[0]!.reason as Error).name, "TimeoutError")
  assert.equal(signals[1]!.aborted, false)
  assert.deepEqual(seen, [{ event: "model.retry", data: { attempt: 1, maxAttempts: 4, reason: "timeout", waitMs: 500, elapsedMs: 4000, patienceMs: Infinity } }])
  assert.equal(clock.pending, 0, "an attempt that ended leaves no clock armed")
})

test("the request's own fault is thrown as it is: one attempt, no wait, no observation", async () => {
  const { clock, seen, policy } = fixture()
  let attempts = 0
  const refused = new Refused(400)
  await assert.rejects(drive(clock, retried(async () => { attempts += 1; throw refused }, policy)), error => error === refused)
  assert.equal(attempts, 1)
  assert.deepEqual(seen, [])
  assert.equal(clock.t, 0)
})

test("retries end at the attempts or at the patience, as ModelUnavailable over the last failure, and say which bound ended them", async () => {
  const counted = fixture({ maxAttempts: 2 })
  let attempts = 0
  await assert.rejects(drive(counted.clock, retried(async () => { attempts += 1; throw new Refused(502) }, counted.policy)), error => error instanceof ModelUnavailable && error.cause instanceof Refused)
  assert.equal(attempts, 2)
  assert.deepEqual(counted.seen.map(line => [line.event, line.data["attempt"], line.data["bound"]]), [["model.retry", 1, undefined], ["model.retry.exhausted", 2, "attempts"]])

  // Retry-After is a minimum the loop honours and never past the patience: a hint beyond it ends the retries at once.
  const hinted = fixture({ maxAttempts: 12, patienceMs: 1000 })
  attempts = 0
  await assert.rejects(drive(hinted.clock, retried(async () => { attempts += 1; throw new Refused(503, { "retry-after": "60" }) }, hinted.policy)), ModelUnavailable)
  assert.equal(attempts, 1)
  assert.deepEqual(hinted.seen, [{ event: "model.retry.exhausted", data: { attempt: 1, maxAttempts: 12, reason: "server", waitMs: 60000, elapsedMs: 0, patienceMs: 1000, bound: "patience" } }])
  assert.equal(hinted.clock.t, 0, "a wait that would end past the patience is not begun")

  // The patience is a wall from the first attempt's start: 500 + 1000 + 2000 of waits fit 4000, the fourth does not.
  const patient = fixture({ maxAttempts: 12, patienceMs: 4000 })
  attempts = 0
  await assert.rejects(drive(patient.clock, retried(async () => { attempts += 1; throw new Refused(500) }, patient.policy)), ModelUnavailable)
  assert.equal(attempts, 4)
  assert.equal(patient.seen.at(-1)!.data["bound"], "patience")
})

test("the caller's abort ends a wait and an attempt at once, as the caller's own: never retried, never classified, never ModelUnavailable", async () => {
  const waiting = new AbortController()
  const wait = fixture({ signal: waiting.signal })
  let attempts = 0
  const work = retried(async () => { attempts += 1; throw new Refused(503) }, wait.policy)
  work.catch(() => undefined)
  await settle()
  assert.equal(wait.clock.pending, 1, "the loop waits out its backoff")
  waiting.abort()
  await assert.rejects(work, error => (error as Error).name === "AbortError" && !(error instanceof ModelUnavailable))
  assert.equal(attempts, 1)
  assert.equal(wait.clock.pending, 0)

  const attempting = new AbortController()
  let classified = 0
  const mid = fixture({ signal: attempting.signal, timeoutMs: 4000, failure: error => { classified += 1; return failure(error) } })
  const own = new Error("the road's word for a cancelled request")
  const cut = retried((_n, signal) => new Promise<string>((_resolve, reject) => signal.addEventListener("abort", () => reject(own), { once: true })), mid.policy)
  cut.catch(() => undefined)
  await settle()
  attempting.abort()
  await assert.rejects(cut, error => error === own)
  assert.equal(classified, 0, "the caller's abort is no failure of the model")
  assert.deepEqual(mid.seen, [])
  assert.equal(mid.clock.pending, 0)

  const before = new AbortController()
  before.abort()
  attempts = 0
  await assert.rejects(retried(async () => { attempts += 1; return "never" }, fixture({ signal: before.signal }).policy), error => (error as Error).name === "AbortError")
  assert.equal(attempts, 0)
})

test("one operation identity rides every attempt of a call; a spent identity is replaced when the road says so; a new call is a new operation", async () => {
  const { clock, seen, policy } = fixture({ failure: error => error instanceof Refused && error.status === 409 ? { reason: "rate", freshKey: true } : failure(error) })
  const keys: string[] = []
  const script = [new Refused(502), new Refused(409), undefined]
  await drive(clock, retried(async (_n, _signal, key) => { keys.push(key); const step = script.shift(); if (step !== undefined) throw step; return "ok" }, policy))
  assert.match(keys[0]!, /^[0-9a-f-]{36}$/)
  assert.equal(keys[0], keys[1], "a retry cannot mint a second paid operation")
  assert.notEqual(keys[1], keys[2])
  assert.deepEqual(seen.map(line => line.data["freshKey"]), [undefined, true])
  const again: string[] = []
  await drive(clock, retried(async (_n, _signal, key) => { again.push(key); return "ok" }, policy))
  assert.notEqual(again[0], keys[2])
})

test("the real clock: an attempt's timeout and the wait between attempts run on the machine's timers", async () => {
  const seen: string[] = []
  const began = performance.now()
  const answer = await retried((n, signal) => n === 2 ? Promise.resolve("ok") : new Promise<string>((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true })),
    { maxAttempts: 2, timeoutMs: 20, failure: () => undefined, log: { warn: (event, data) => { seen.push(`${event}:${(data as { reason: string }).reason}`) } }, backoff: { delay: () => 15 } as unknown as RetryBackoff })
  assert.equal(answer, "ok")
  assert.deepEqual(seen, ["model.retry:timeout"])
  assert.ok(performance.now() - began >= 30)
})

test("the three roads say a retry in the same words: one overloaded answer, one model.retry line of one shape on each", async () => {
  const lines: string[] = []
  const log = new Logger("model", new LogConfig("warn"), { write: line => { lines.push(line) } })
  const flaky = (ok: () => Response): typeof globalThis.fetch => { let calls = 0; return async () => ++calls === 1 ? new Response(JSON.stringify({ error: { message: "busy" } }), { status: 503, headers: { "content-type": "application/json", "retry-after": "0" } }) : ok() }
  const context: Context = { request: "r", system: "s", messages: [{ role: "user", content: [{ kind: "text", text: "go" }] }], tools: [], addresses: [] }
  const shared = { key: "fixture", maxRequestBytes: 100_000, maxAttempts: 2, timeoutMs: 5000, patienceMs: 5000, log }
  const message = { type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: "ok" }] }
  await new ResponsesModel({ ...shared, provider: "openrouter", model: "fixture", maxOutput: 8, fetch: flaky(() => Response.json({ id: "ok", status: "completed", output: [message] })) }).generate(context)
  const events = [{ type: "message_start", message: { id: "m", type: "message", role: "assistant", model: "claude", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 } } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }, { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } }, { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } }, { type: "message_stop" }]
  await new AnthropicModel({ ...shared, model: "claude", maxOutput: 8, fetch: flaky(() => new Response(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } })) }).generate(context)
  await new ClassifierModel({ ...shared, provider: "openrouter", model: "typesafe/jev", fetch: flaky(() => Response.json({ answers: { urgent: { type: "noul", noul: 0.9 } } })) })
    .classify("state", classifierQuestions({ urgent: { type: "noul", instructions: "The customer needs a reply within the hour." } }))
  const retries = lines.map(line => parseJson(line) as { event: string; provider: string; data: Record<string, unknown> }).filter(line => line.event.startsWith("model.retry"))
  assert.deepEqual(retries.map(line => [line.provider, line.event, line.data["attempt"], line.data["reason"], line.data["maxAttempts"], line.data["patienceMs"]]),
    ["openrouter", "anthropic", "openrouter"].map(provider => [provider, "model.retry", 1, "server", 2, 5000]))
  for (const line of retries) assert.deepEqual(Object.keys(line.data).sort(), ["attempt", "elapsedMs", "maxAttempts", "patienceMs", "reason", "waitMs"])
})

test("no model adapter holds a retry loop of its own: the wait, the backoff and the retry's word live in one module", () => {
  const root = fileURLToPath(new URL("..", import.meta.url))
  const models = join(root, "adapters/models")
  const owner = "adapters/models/responses/retry-backoff.ts"
  const files = (directory: string): string[] => readdirSync(directory, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? files(join(directory, entry.name)) : entry.name.endsWith(".ts") ? [join(directory, entry.name)] : [])
  // What a retry loop is made of. A live session's redial is a socket's own protocol and carries none of these.
  const markers: ReadonlyArray<readonly [RegExp, string]> = [
    [/\bRetryBackoff\b/, "holds a backoff of its own"],
    [/\.delay\s*\(/, "computes a retry's wait"],
    [/["'`]model\.retry/, "says a retry in its own words"],
    [/node:timers\/promises/, "waits between attempts by itself"],
    [/\bmaxRetries\s*:(?!\s*0\b)/, "turns an SDK's own retries on"],
  ]
  const violations: string[] = []
  let roads = 0
  for (const path of files(models)) {
    const file = relative(root, path).replaceAll("\\", "/")
    if (file === owner) continue
    const source = readFileSync(path, "utf8")
    for (const [marker, fault] of markers) if (marker.test(source)) violations.push(`${file} ${fault}`)
    // A road observed as a generation or a classification is a model call over HTTP: it is retried by the one loop,
    // and an SDK client it builds has its own retries off.
    if (/\bobserve(?:Generation|Classification)\s*\(/.test(source) && !/^export const observe/m.test(source)) {
      roads += 1
      if (!/\bretried\s*\(/.test(source)) violations.push(`${file} calls a model outside the retry loop`)
      if (/new (?:OpenAI|Anthropic)\s*\(/.test(source) && !/\bmaxRetries\s*:\s*0\b/.test(source)) violations.push(`${file} builds an SDK client and leaves its own retries on (the SDK's default)`)
    }
  }
  assert.deepEqual(violations, [])
  assert.equal(roads, 3, "the Responses, Messages and decisions roads; a new road joins the loop and this count")
})
