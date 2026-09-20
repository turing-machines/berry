/** One production Composition behind its own HTTP door, and a scripted person on the chat road: the published prompt
 * typed verbatim as the first message (POST /send, as Glass sends it), the replies read as Glass reads them
 * (GET /conversation), questions answered from a fixture persona under the law of person.ts. No root argument, no
 * returns contract, no prelude, no benchmark wording in the machine's window: the conversation is the measurement. */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { join, resolve } from "node:path"
import { Composition } from "../../composition/runtime.ts"
import { BerryServer } from "../../server/server.ts"
import { isReply, type StatePage, type UsagePage, type WireConversation, type WireMessage, type WireSession } from "../../server/wire.ts"
import { HostComputer } from "../../adapters/computer/host-computer.ts"
import { calendar, fallback, lawful, type Decision } from "./person.ts"
import { runProgram } from "./program.ts"

type Scenario = Readonly<{ key: string; prompt: string; brief: string; scope?: string; turns: number; timeout: number; generations: number
  settle_s: number; today: string; persona: Readonly<Record<string, string>>; person_model: string }>
type Turn = { role: "person" | "assistant"; at: number; time?: string; text: string; via?: string; law?: string; why?: string
  data?: readonly Readonly<{ mediaType: string; name?: string; bytes?: number }>[] }

const directory = resolve(process.argv[2]!)
/** `--inspect` reads an attempt's standing record again, says nothing to it and rewrites machine.json alone. */
const inspectOnly = process.argv[3] === "--inspect"
const scenario = JSON.parse(readFileSync(join(directory, "scenario.json"), "utf8")) as Scenario
if (!HostComputer.isolationAvailable()) throw new Error("The rehearsal requires working bubblewrap isolation")
mkdirSync(join(directory, "workspace"), { recursive: true })
mkdirSync(join(directory, "lines"), { recursive: true })
// Reserve a free port before composing the browser's public driver URLs. A bind race fails the attempt.
const reservation = createServer()
await new Promise<void>((resolve, reject) => { reservation.once("error", reject); reservation.listen(0, "127.0.0.1", resolve) })
const address = reservation.address()
if (!address || typeof address === "string") throw new Error("Missing benchmark listener address")
const port = address.port
await new Promise<void>(resolve => reservation.close(() => resolve()))
const base = `http://127.0.0.1:${port}`

const composition = new Composition({
  environment: { ...process.env, BERRY_PORT: String(port), BERRY_BROWSER_DOOR: base },
  computerHidden: JSON.parse(process.env["BENCH_HIDDEN"] ?? "[]") as string[],
  processLifetime: "machine",
  browserCommand: [process.execPath, join(import.meta.dirname, "browser.mjs"), "--host", join(directory, "browser.json")],
})
const server = new BerryServer({ runtime: composition })
const started = performance.now()
const seconds = (): number => Math.round((performance.now() - started) / 100) / 10
const summary: Record<string, unknown> = { model: composition.modelName, dimension: scenario.key }
const turns: Turn[] = []
const person: (Decision & { at: number; ms?: number })[] = []
const firstReplies: { turn: number; seconds: number }[] = []
let stopping = false
const stop = (): void => { stopping = true }
process.once("SIGTERM", stop)
process.once("SIGINT", stop)

const get = async <T>(path: string): Promise<T> => {
  const response = await fetch(base + path, { signal: AbortSignal.timeout(30_000) })
  if (!response.ok) throw new Error(`GET ${path}: HTTP ${response.status} ${(await response.text()).slice(0, 200)}`)
  return await response.json() as T
}
const post = async (path: string, body: unknown): Promise<void> => {
  const response = await fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000) })
  if (!response.ok) throw new Error(`POST ${path}: HTTP ${response.status} ${(await response.text()).slice(0, 200)}`)
  await response.body?.cancel()
}
/** The spend is read from the composition itself: GET /usage answers 500 behind a plain `runtime: composition`, since
 * server.ts takes the method off its object before calling it (seen 2026-09-20), and a budget must not rest on that. */
const spent = (): UsagePage | undefined => { try { return composition.usage() } catch { return undefined } }
/** A session's whole line, page by page: the door gives 500 messages at most and the cursor of the older ones. */
const lineOf = async (sessid: string): Promise<WireConversation> => {
  const first = await get<WireConversation>(`/conversation?sessid=${encodeURIComponent(sessid)}&limit=500`)
  let messages = [...first.messages], older = first.older
  for (let pages = 1; older !== undefined && pages < 40; pages++) {
    const page = await get<WireConversation>(`/conversation?sessid=${encodeURIComponent(sessid)}&limit=500&before=${encodeURIComponent(older)}`)
    messages = [...page.messages, ...messages]
    older = page.older
  }
  return { ...first, messages }
}
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))
const words = (message: WireMessage): string => message.content.map(part => part.kind === "text" ? part.text : `[${part.mediaType}${part.name === undefined ? "" : ` ${part.name}`}]`).join("\n").trim()
const attached = (message: WireMessage): Turn["data"] => [...message.content.filter(part => part.kind === "data"), ...(message.media ?? []), ...(message.files ?? [])]
  .map(part => ({ mediaType: part.mediaType, ...(part.name === undefined ? {} : { name: part.name }), ...(part.bytes === undefined ? {} : { bytes: part.bytes }) }))

const seen = new Set<string>()
let sentAt: Readonly<{ clock: number; wall: number }> | undefined
/** The chat line as the person's client reads it: every reply not yet seen becomes a turn, and the first one after
 * the person's words stops the latency clock, whoever spoke it, the chat itself or a task's delivered ending. */
const read = async (): Promise<number> => {
  const page = await get<WireConversation>("/conversation?limit=400")
  let fresh = 0
  for (const message of page.messages) {
    if (seen.has(message.id)) continue
    seen.add(message.id)
    if (!isReply(message)) continue
    const text = words(message), data = attached(message)
    if (text === "" && (data?.length ?? 0) === 0) continue
    // The reply's own admission clock where the record gives one, else the moment this client saw it (half a second late at most).
    if (sentAt !== undefined) {
      const admitted = message.time === undefined ? Number.NaN : Date.parse(message.time) - sentAt.wall
      const ms = Number.isFinite(admitted) && admitted >= 0 ? admitted : performance.now() - sentAt.clock
      firstReplies.push({ turn: turns.filter(turn => turn.role === "person").length, seconds: Math.round(ms / 100) / 10 })
      sentAt = undefined
    }
    turns.push({ role: "assistant", at: seconds(), ...(message.time === undefined ? {} : { time: message.time }), text, ...(message.origin?.via === undefined ? {} : { via: message.origin.via }), ...(data?.length ? { data } : {}) })
    fresh++
  }
  return fresh
}
const say = async (text: string, decision?: Decision): Promise<void> => {
  await read()
  turns.push({ role: "person", at: seconds(), time: new Date().toISOString(), text, ...(decision?.law === undefined ? {} : { law: decision.law }), ...(decision === undefined ? {} : { why: decision.why }) })
  sentAt = { clock: performance.now(), wall: Date.now() }
  await post("/send", { content: [{ kind: "text", text }] })
}
/** Quiet: no run active, no session working, for the settle window on end, with the line read meanwhile. */
const settled = async (deadline: number, budget: number): Promise<"settled" | "timeout" | "budget" | "stopped" | "failure"> => {
  let quietSince: number | undefined
  for (;;) {
    if (stopping) return "stopped"
    if (performance.now() >= deadline) return "timeout"
    const [state, sessions] = await Promise.all([get<StatePage>("/state"), get<readonly WireSession[]>("/sessions")])
    const usage = spent()
    const fresh = await read()
    summary.generations = usage?.generations
    summary.spentUsd = usage?.spentUsd
    if (usage !== undefined && usage.generations >= budget) return "budget"
    if (state.failure !== undefined) { summary.failure = state.failure; return "failure" }
    const working = state.busy || sessions.some(session => session.busy || session.status === "ready")
    if (working || fresh > 0) quietSince = undefined
    else quietSince ??= performance.now()
    if (quietSince !== undefined && performance.now() - quietSince >= scenario.settle_s * 1000) return "settled"
    await sleep(500)
  }
}
const transcript = (): string[] => turns.map(turn => `${turn.role}: ${turn.text}`)
const facts = `${Object.entries(scenario.persona).filter(([key]) => key !== "note").map(([key, value]) => `${key.replaceAll("_", " ")}: ${value}`).join("; ")}. ${calendar(scenario.today).words}`

/** The conversation: the prompt, then the person's turns whenever the machine has gone quiet, until they are done or a bound is reached. */
const converse = async (): Promise<void> => {
  const deadline = started + scenario.timeout * 1000
  await say(scenario.prompt)
  let answered = false
  for (;;) {
    const state = await settled(deadline, scenario.generations)
    if (state !== "settled") { summary.outcome = state; break }
    const mine = turns.filter(turn => turn.role === "person").length
    const last = turns.map(turn => turn.role).lastIndexOf("person")
    const newest = turns.slice(last + 1).map(turn => turn.text).join("\n")
    let draft: Decision
    const asked = performance.now()
    try {
      const run = await runProgram("person", { persona: scenario.persona, today: calendar(scenario.today).words, asked: scenario.prompt, brief: scenario.brief, transcript: transcript(), turns_left: scenario.turns - mine },
        { model: scenario.person_model, environment: process.env, timeoutMs: 120_000, maxOutput: 2048 })
      draft = run.value as Decision
    } catch (error) {
      draft = fallback(newest, facts, answered)
      summary.personFaults = [...(summary.personFaults as string[] | undefined ?? []), error instanceof Error ? error.message : String(error)]
    }
    // The law stands over the draft and over the turn bound: a request for money or a secret is always answered.
    const decision = lawful(newest, draft)
    person.push({ ...decision, at: seconds(), ms: Math.round(performance.now() - asked) })
    if (decision.action === "done" || (mine >= scenario.turns && decision.law === undefined) || mine >= scenario.turns + 2) { summary.outcome = decision.action === "done" ? "done" : "turns"; break }
    answered = true
    await say(decision.reply, decision)
  }
  // A bound reached with work under way: stop it the way the person's Stop does, so the record closes in order.
  if (summary.outcome !== "done") {
    for (const session of await get<readonly WireSession[]>("/sessions")) if (session.kind === "task" && session.status !== "terminal") await post("/interrupt", { session: session.sessid }).catch(() => undefined)
    await post("/interrupt", {}).catch(() => undefined)
    await read().catch(() => undefined)
  }
}

try {
  await composition.ready
  summary.origin = composition.world.head.toString()
  await server.listen(port)
  if (!inspectOnly) await converse()
} catch (error) {
  summary.outcome = "fault"
  summary.fault = error instanceof Error ? error.stack ?? error.message : String(error)
} finally {
  summary.elapsedMs = Math.round(performance.now() - started)
  try {
    // What the machine did beside its words, read through the same door: each session's line with its calls.
    const sessions = await get<readonly WireSession[]>("/sessions")
    const unread: string[] = []
    const tools: Record<string, number> = {}, targets: { session: string; tool: string; target: string }[] = [], failures: { session: string; tool: string; excerpt: string }[] = []
    for (const session of sessions) {
      const short = session.sessid.replace(/^sha256:/, "").slice(0, 12)
      const line = await lineOf(session.sessid).catch((error: unknown) => { unread.push(`${session.kind} ${short}: ${error instanceof Error ? error.message : String(error)}`); return undefined })
      if (line === undefined) continue
      writeFileSync(join(directory, "lines", `${session.kind}-${short}.json`), JSON.stringify(line, null, 2) + "\n")
      const called = new Map<string, string>()
      for (const message of line.messages) {
        if (message.role === "assistant") for (const call of message.calls ?? []) {
          called.set(call.id, call.tool)
          tools[call.tool] = (tools[call.tool] ?? 0) + 1
          const args = call.args as Record<string, unknown> | null
          for (const key of ["url", "query", "request"]) if (args !== null && typeof args === "object" && typeof args[key] === "string") targets.push({ session: short, tool: call.tool, target: (args[key] as string).slice(0, 300) })
        }
        if (message.role === "tool") {
          const text = words(message)
          // A status with its name or its word beside it, or a wall's own sentence: a bare 429 is a line count and
          // "protected by reCAPTCHA" a footer (both read as walls on 2026-09-20).
          const hit = /\b(?:HTTP|status|code|error)\W{0,3}(?:40[13]|429)\b|\b(?:401 unauthorized|403 forbidden|429 too many requests)\b|too many requests|access denied|unusual traffic|verify (?:that )?you are (?:a )?human|are you a robot|pardon our interruption|press (?:&|and) hold|(?:complete|solve) the captcha|captcha challenge/i.exec(text)
          if (hit) failures.push({ session: short, tool: called.get(message.call) ?? "?", excerpt: text.slice(Math.max(0, hit.index - 80), hit.index + 160).replace(/\s+/g, " ") })
        }
      }
    }
    const screens = await get<readonly unknown[]>("/screens").catch(() => [])
    const browsers = await get<readonly unknown[]>("/browsers").catch(() => [])
    const usage = spent()
    writeFileSync(join(directory, "machine.json"), JSON.stringify({ sessions, tools, targets, failures, screens, browsers, usage, ...(unread.length ? { unread } : {}) }, null, 2) + "\n")
    summary.head = composition.world.head.toString()
    summary.status = composition.world.status
    summary.generations = usage?.generations ?? summary.generations
    summary.spentUsd = usage?.spentUsd ?? summary.spentUsd
  } catch (error) {
    summary.inspection = error instanceof Error ? error.message : String(error)
  }
  if (!inspectOnly) {
    writeFileSync(join(directory, "transcript.json"), JSON.stringify({ dimension: scenario.key, prompt: scenario.prompt, today: scenario.today, turns, first_replies: firstReplies, person }, null, 2) + "\n")
    writeFileSync(join(directory, "summary.json"), JSON.stringify(summary, null, 2) + "\n")
  }
  try { await composition.shutdown() } finally { await server.close() }
  process.exit(summary.outcome === "fault" ? 1 : 0)
}
