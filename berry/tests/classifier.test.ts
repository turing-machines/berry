import assert from "node:assert/strict"
import test from "node:test"
import { ModelCatalog } from "../adapters/models/model-catalog.ts"
import { ModelFactory } from "../adapters/models/model-factory.ts"
import { ClassifierModel } from "../adapters/models/systemone/classifier-model.ts"
import { ModelUnavailable, classifierAnswers, classifierQuestions, type ClassifierQuestions } from "../model.ts"
import { parseJson } from "../utils/parse-json.cjs"

const catalog = ModelCatalog.fromText(`
providers:
  router: {protocol: openrouter, auth_env: FIXTURE_KEY}
  cloud: {protocol: openrouter, auth_env: FIXTURE_KEY, base_url: https://account.invalid/api/inference}
models:
  chat: {provider: router, wire: vendor/chat, max_output: 1024, modalities: {input: [text], output: [text]}}
  decide: {provider: router, wire: typesafe/jev-1.13, class: classifier, context: 32000, modalities: {input: [text], output: []}, price: {input: 0.042, output: 0}}
  hosted: {provider: cloud, wire: typesafe/jev-1.13, class: classifier, context: 32000, modalities: {input: [text], output: []}}
`)

const questions: ClassifierQuestions = classifierQuestions({
  urgent: { type: "noul", instructions: "The customer needs a reply within the hour." },
  team: { type: "choice", instructions: "Which team handles this?", criteria: { billing: null, technical: "product defects" } },
  mood: { type: "score", instructions: "How upset is the customer?", criteria: ["calm", "annoyed", "furious"] },
})
const answers = {
  urgent: { type: "noul", noul: 0.93 },
  team: { type: "choice", choice: "billing", probabilities: { billing: 0.97, technical: 0.03 }, confidence: 0.95 },
  mood: { type: "score", score: 1.4, legend: { "0": "calm", "1": "annoyed", "2": "furious" }, probabilities: { "0": 0.1, "1": 0.4, "2": 0.5 }, confidence: 0.4 },
}
const road = { model: "typesafe/jev-1.13-20260917", answers, usage: { input_tokens: 427, output_tokens: 70, cost: 0.000017934 }, id: "gen-dec-1", provider: "TypeSafe" }

const factory = (fetch: typeof globalThis.fetch, options: Partial<ConstructorParameters<typeof ModelFactory>[0]> = {}): ModelFactory =>
  new ModelFactory({ catalog, authority: () => ({ environment: { FIXTURE_KEY: "fixture" } }), maxAttempts: 3, timeoutMs: 5000, maxRequestBytes: 65536, fetch, ...options })

test("a classifier row is opened by classify and never by create or openLive; the wire is the System One body on the decisions road", async () => {
  const seen: Array<{ url: string; init: RequestInit }> = []
  const fetch: typeof globalThis.fetch = async (url, init) => { seen.push({ url: String(url), init: init! }); return Response.json(road) }
  const made = factory(fetch)
  assert.throws(() => made.create("decide"), /classifies and does not generate/)
  assert.throws(() => made.openLive("decide", { context: undefined as never, onInput: () => "", onEvent: () => {} }), /classifies and does not generate/)
  assert.throws(() => made.classify("chat"), /generates and does not classify/)
  const classified = await made.classify("decide").classify({ ticket: "Charged twice for order A-104" }, questions)
  assert.equal(seen[0]!.url, "https://openrouter.ai/api/alpha/decisions")
  assert.equal(seen[0]!.init.method, "POST")
  assert.equal(seen[0]!.init.redirect, "error")
  const headers = seen[0]!.init.headers as Record<string, string>
  assert.equal(headers["authorization"], "Bearer fixture")
  assert.match(headers["idempotency-key"]!, /^[0-9a-f-]{36}$/)
  assert.deepEqual(parseJson(seen[0]!.init.body as string), { model: "typesafe/jev-1.13", state: { ticket: "Charged twice for order A-104" }, questions })
  assert.deepEqual(classified.answers, {
    urgent: { type: "noul", noul: 0.93 },
    team: { type: "choice", choice: "billing", probabilities: { billing: 0.97, technical: 0.03 }, confidence: 0.95 },
    mood: { type: "score", score: 1.4, probabilities: { "0": 0.1, "1": 0.4, "2": 0.5 }, confidence: 0.4 },
  }, "the legend and the road's identity stay on the wire; the answers are the contract's")
  assert.deepEqual(classified.usage, { input: 427, output: 70, model: "typesafe/jev-1.13" }, "usage rides under the catalog's wire id, not the road's dated permaslug")
  await made.classify("hosted").classify("state", questions)
  assert.equal(seen[1]!.url, "https://account.invalid/api/inference/decisions", "a gateway's base URL carries the same road")
})

test("the road's failures: rate limits and server faults are retried within the attempts, a refused body is not", async () => {
  let calls = 0
  const flaky: typeof globalThis.fetch = async () => (++calls === 1 ? new Response("busy", { status: 429, headers: { "retry-after": "0" } }) : Response.json(road))
  const classified = await factory(flaky).classify("decide").classify("s", questions)
  assert.equal(calls, 2)
  assert.equal(classified.answers["urgent"]!.type, "noul")
  calls = 0
  const down: typeof globalThis.fetch = async () => { calls += 1; return new Response("down", { status: 503 }) }
  await assert.rejects(factory(down, { maxAttempts: 2 }).classify("decide").classify("s", questions), ModelUnavailable)
  assert.equal(calls, 2, "the attempts bound the retries")
  calls = 0
  const refused: typeof globalThis.fetch = async () => { calls += 1; return new Response('{"error":{"message":"User not found.","code":401}}', { status: 401 }) }
  await assert.rejects(factory(refused).classify("decide").classify("s", questions), /classification refused \(401\)/)
  assert.equal(calls, 1, "a refused request is the request's own fault, not the road's")
  const bound = new ClassifierModel({ provider: "openrouter", key: "k", model: "typesafe/jev-1.13", maxRequestBytes: 64, maxAttempts: 1, timeoutMs: 1000, fetch: async () => Response.json(road) })
  assert.throws(() => bound.classify("x".repeat(100), questions), /exceeds the 64 byte bound/)
})

test("a classification that does not answer within its attempt's clock is asked again under the same operation; the caller's abort ends it as the caller's own", async () => {
  const keys: string[] = []
  // The first attempt never answers: it ends only when its signal does, as a request on a dead upstream would.
  const silent: typeof globalThis.fetch = (_url, init) => {
    keys.push((init!.headers as Record<string, string>)["idempotency-key"]!)
    if (keys.length > 1) return Promise.resolve(Response.json(road))
    return new Promise((_resolve, reject) => init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason), { once: true }))
  }
  const classified = await factory(silent, { classifyTimeoutMs: 30 }).classify("decide").classify("s", questions)
  assert.equal(classified.answers["urgent"]!.type, "noul")
  assert.equal(keys.length, 2, "the timeout is a failure of the road, retried, where the answer was simply lost")
  assert.equal(keys[0], keys[1], "the retry cannot mint a second paid classification")
  keys.length = 0
  const caller = new AbortController()
  const never: typeof globalThis.fetch = (_url, init) => { keys.push("asked"); setTimeout(() => caller.abort(), 10); return new Promise((_resolve, reject) => init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason), { once: true })) }
  await assert.rejects(factory(never).classify("decide").classify("s", questions, caller.signal), error => (error as Error).name === "AbortError" && !(error instanceof ModelUnavailable))
  assert.equal(keys.length, 1, "an abort is never retried")
})

test("answers are admitted only as the questions asked: one per question, of its type, within its options and levels", async () => {
  const ask = async (body: unknown) => factory(async () => Response.json(body)).classify("decide").classify("s", questions)
  for (const broken of [
    { ...road, answers: { ...answers, urgent: { type: "noul", noul: 1.2 } } },
    { ...road, answers: { ...answers, team: { ...answers.team, choice: "legal" } } },
    { ...road, answers: { ...answers, team: { ...answers.team, probabilities: { billing: 0.5, technical: 0.1 } } } },
    { ...road, answers: { ...answers, team: { ...answers.team, probabilities: { billing: 0.5, legal: 0.5 } } } },
    { ...road, answers: { ...answers, mood: { ...answers.mood, score: 2.5 } } },
    { ...road, answers: { ...answers, mood: { ...answers.mood, type: "choice" } } },
    { ...road, answers: { urgent: answers.urgent, team: answers.team } },
    { ...road, answers: { ...answers, extra: { type: "noul", noul: 0.5 } } },
    { ...road, answers: "yes" },
    "not json",
  ]) await assert.rejects(ask(broken), `${JSON.stringify(broken).slice(0, 80)} was admitted`)
  const bare = await ask({ answers })
  assert.equal(bare.usage, undefined, "a road that counts nothing leaves the usage unknown")
  assert.deepEqual(classifierAnswers(questions, answers), bare.answers)
})

test("questions are the contract's data: named, typed, worded, with bounded options and levels", () => {
  assert.throws(() => classifierQuestions({}), /at least one/)
  assert.throws(() => classifierQuestions({ "bad name": { type: "noul", instructions: "x" } }), /named by letters/)
  assert.throws(() => classifierQuestions({ q: { type: "guess", instructions: "x" } }), /noul, choice or score/)
  assert.throws(() => classifierQuestions({ q: { type: "noul", instructions: " " } }), /expected words/)
  assert.throws(() => classifierQuestions({ q: { type: "noul", instructions: "x", criteria: { maybe: "y" } } }), /name true and false/)
  assert.throws(() => classifierQuestions({ q: { type: "choice", instructions: "x", criteria: { only: null } } }), /2 to 255 options/)
  assert.throws(() => classifierQuestions({ q: { type: "score", instructions: "x", criteria: ["one"] } }), /2 to 10 ordered levels/)
  assert.throws(() => classifierQuestions({ q: { type: "noul", instructions: "x", extra: 1 } }), /unknown field extra/)
  const many = Object.fromEntries(Array.from({ length: 256 }, (_, index) => [`o${index}`, null]))
  assert.throws(() => classifierQuestions({ q: { type: "choice", instructions: "x", criteria: many } }), /2 to 255 options/)
  const made = classifierQuestions({ q: { type: "noul", instructions: "x", criteria: { true: "holds" } } })
  assert.ok(Object.isFrozen(made))
  assert.deepEqual(made, { q: { type: "noul", instructions: "x", criteria: { true: "holds" } } })
})
