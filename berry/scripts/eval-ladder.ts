import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { Json } from "../tape/hash.ts"
import { isJsonRecord } from "../tape/hash.ts"
import type { Block } from "../tape/block.ts"
import { callsOf, recordOfContent } from "../tape/block.ts"
import { MemoryTape } from "../adapters/memory-storage.ts"
import { Processor } from "../processor/processor.ts"
import type { Loop } from "../processor/loop.ts"
import { loopOf } from "../processor/loop.ts"
import { TRAP_TABLE } from "../processor/instructions.ts"
import { Port } from "../world/port.ts"
import { SEND_TOOL, SWITCH_TOOL, monitorReturn, monitorSend, monitorSwitch, processOf } from "../monitor/monitor.ts"
import { loadDotEnv } from "../infra/env.ts"
import { readCatalog } from "../model/catalog.ts"
import { assembleModel } from "../adapters/assemble.ts"

/**
 * Ladder evals: the three call forms the monitor claims, run against a
 * REAL model — the closed subroutine (Wheeler jump, 1949), the nested
 * call with a saved link register (the stack, ALGOL 60), and the
 * coroutine ping-pong (Conway, 1963). A test proves the machine; an
 * eval proves the MODEL can drive it through the wire's own diagnostic —
 * every criterion reads the tape and the registers, never the model's
 * prose alone.
 *
 *   npx tsx scripts/eval-ladder.ts        (BERRY_MODEL picks the model)
 */

loadDotEnv(join(import.meta.dirname, "..", "..", ".env"))

const modelName = process.env["BERRY_MODEL"] ?? "gpt-4o-mini"
const catalog = readCatalog(join(import.meta.dirname, "..", "catalog", "models.yaml"))
// the monitor's tools alone — the model learns switch and send from
// the same resident wires production projects
const wires = [SWITCH_TOOL, SEND_TOOL]
const TABLE = { ...TRAP_TABLE, switch: monitorSwitch, send: monitorSend }
const BUDGET = 24
const SCENARIO_MS = 240_000

/** The build floor's seam (GEPA): a compile pass may hand candidate
 * texts for named components — the scenario reads the override or its
 * own default; production runs carry no overrides file. */
const OVERRIDES: Readonly<{ [name: string]: string }> = (() => {
  const path = process.env["EVAL_OVERRIDES"]
  if (path === undefined) return {}
  return JSON.parse(readFileSync(path, "utf8")) as { [name: string]: string }
})()
const componentText = (name: string, fallback: string): string => OVERRIDES[name] ?? fallback

const ROOT_SYSTEM =
  "You are the root context of a language machine. The registers region in your context lists bound names; the tools in your table are real. Follow the task in your input exactly, then stop."

type Check = Readonly<{ name: string; pass: boolean; observed: string }>

const fixture = (budget = BUDGET) => {
  const tape = new MemoryTape()
  const model = assembleModel(catalog, modelName, process.env, wires)
  // the production configuring: the idle hook beside the table — a called
  // context that drops its return tool call is returned by the monitor
  const processor = new Processor(tape, model, TABLE)
  const loop = loopOf(processor, { budget, idle: monitorReturn })
  const port = new Port(processor)
  return { tape, processor, loop, port }
}

/** Every recorded switch call, split by its road: {system} spawns, {to} restores. */
const switchCalls = (processor: Processor, tape: MemoryTape): { spawns: Json[]; restores: Json[] } => {
  const spawns: Json[] = []
  const restores: Json[] = []
  for (const hash of tape.scan()) {
    const block = processor.read(hash)
    if (block?.body.kind !== "output") continue
    for (const held of callsOf(block.body.completion)) {
      if (held.tool !== "switch") continue
      if (isJsonRecord(held.args) && typeof held.args["to"] === "string") restores.push(held.args)
      else spawns.push(held.args)
    }
  }
  return { spawns, restores }
}

const imagesOn = (processor: Processor, tape: MemoryTape): number => {
  let count = 0
  for (const hash of tape.scan()) {
    const block = processor.read(hash)
    if (block !== undefined && processOf(block.body) !== undefined) count += 1
  }
  return count
}

const textOfContent = (block: Block): string => {
  const parts = block.body.kind === "output" ? block.body.completion.content : "content" in block.body ? block.body.content : []
  return parts
    .map((part) => (part.kind === "text" ? part.text : part.kind === "json" ? JSON.stringify(part.value) : ""))
    .join(" ")
}

/** The trajectory's last words: the report may ride a halt or the close
 * trap's own content — the model picks the ending, the eval reads either. */
const lastWords = (processor: Processor, tape: MemoryTape): string => {
  let last = ""
  for (const hash of tape.scan()) {
    const block = processor.read(hash)
    if (block?.body.kind !== "output") continue
    const text = textOfContent(block)
    if (text.trim() !== "") last = text
  }
  return last
}

const inputsMatching = (processor: Processor, tape: MemoryTape, pattern: RegExp): number => {
  let count = 0
  for (const hash of tape.scan()) {
    const block = processor.read(hash)
    if (block?.body.kind === "input" && pattern.test(textOfContent(block).trim())) count += 1
  }
  return count
}

/** The scenario's ordered blocks — the ground the richer checks read. */
const blocksOn = (processor: Processor, tape: MemoryTape): readonly Block[] => {
  const out: Block[] = []
  for (const hash of tape.scan()) {
    const block = processor.read(hash)
    if (block !== undefined) out.push(block)
  }
  return out
}

/** Machine-performed returns: the monitor's idle hook fired. */
const machineReturns = (blocks: readonly Block[]): number =>
  blocks.filter(
    (block) =>
      block.body.kind === "input" &&
      block.provenance === "monitor" &&
      typeof (recordOfContent(block.body.content) ?? {})["returned"] === "string",
  ).length

const resultsMatching = (blocks: readonly Block[], pattern: RegExp): number =>
  blocks.filter((block) => block.body.kind === "result" && pattern.test(JSON.stringify(block.body.content))).length

const preemptions = (blocks: readonly Block[]): number =>
  blocks.filter((block) => block.body.kind === "output" && block.body.completion.stop === "watchdog").length

/** First scan index of an input whose trimmed text matches; -1 if none. */
const inputAt = (blocks: readonly Block[], pattern: RegExp): number =>
  blocks.findIndex((block) => block.body.kind === "input" && pattern.test(textOfContent(block).trim()))

const trapsOf = (blocks: readonly Block[], tool: string): readonly Json[] =>
  blocks
    .flatMap((block) =>
      block.body.kind === "output" ? callsOf(block.body.completion).filter((held) => held.tool === tool).map((held) => held.args) : [],
    )

/** Every saved image's mail, in tape order. */
const mailsOn = (blocks: readonly Block[]): readonly (readonly string[])[] =>
  blocks.map((block) => processOf(block.body)?.mail).filter((mail): mail is readonly string[] => mail !== undefined)

const trace = (processor: Processor, tape: MemoryTape): string => {
  const lines: string[] = []
  for (const hash of tape.scan()) {
    const block = processor.read(hash)
    if (block === undefined) continue
    const clip = textOfContent(block).replaceAll("\n", " ").slice(0, 120)
    if (block.body.kind === "output") {
      const call = callsOf(block.body.completion)[0]
      lines.push(`  output/${block.body.completion.stop}${call === undefined ? "" : ` ${call.tool} ${JSON.stringify(call.args).slice(0, 120)}`} ${clip}`)
    } else if (block.body.kind !== "data") {
      lines.push(`  ${block.body.kind} ${clip}`)
    }
  }
  return lines.slice(-60).join("\n")
}

/** One scenario under a wall clock: a model that loops past the budget is
 * cut by the watchdog, and a chain that never settles fails here — the
 * eval must terminate, so a timeout exits the whole run (the exit is
 * what stops the spend). */
const drainWithin = async (loop: Loop): Promise<boolean> => {
  let clock: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<"timeout">((wake) => {
    clock = setTimeout(() => wake("timeout"), SCENARIO_MS)
  })
  const outcome = await Promise.race([loop.drain().then(() => "settled" as const), timeout])
  if (clock !== undefined) clearTimeout(clock)
  return outcome === "settled"
}

type Outcome = Readonly<{ checks: readonly Check[]; tail: string }>

type Scenario = Readonly<{ name: string; run: () => Promise<Outcome> }>

const scenarios: readonly Scenario[] = [
  {
    name: "closed-call — Wheeler jump (1949): switch out, compute, switch back to caller",
    run: async () => {
      const { tape, processor, loop, port } = fixture()
      const rootPin = port.put(ROOT_SYSTEM)
      const workerPin = port.put(
        'You are an arithmetic subroutine. Solve the task in your input and state the numeric result plainly. Then return control with switch { to: "caller" } — your caller reads your words after the return.',
      )
      processor.writeRegisters([
        { name: "system", block: rootPin },
        { name: "worker", block: workerPin },
      ])
      port.deliver(
        'Call the subroutine standing as `worker`: issue switch { system: "worker", input: "multiply 17 by 23" }. When control returns to you, report the number the subroutine computed and stop.',
      )
      const settled = await drainWithin(loop)
      const { spawns, restores } = switchCalls(processor, tape)
      const answer = lastWords(processor, tape)
      const checks = [
        { name: "the chain settled", pass: settled, observed: settled ? "settled" : "TIMEOUT" },
        { name: "the call went out (switch {system})", pass: spawns.length >= 1, observed: `${spawns.length} spawn(s)` },
        { name: "the return came back (switch {to})", pass: restores.length >= 1, observed: `${restores.length} restore(s)` },
        { name: "a process image stands on the tape", pass: imagesOn(processor, tape) >= 1, observed: `${imagesOn(processor, tape)} image(s)` },
        { name: "the root registers are restored", pass: processor.state().registers.system === rootPin, observed: String(processor.state().registers.system).slice(0, 18) },
        { name: "the answer is the subroutine's (391)", pass: answer.includes("391"), observed: answer.slice(0, 120) || "(no words)" },
      ]
      return { checks, tail: trace(processor, tape) }
    },
  },
  {
    name: "nested-call — the stack (ALGOL 60): outer saves the link register, calls inner, unwinds home",
    run: async () => {
      const { tape, processor, loop, port } = fixture()
      const rootPin = port.put(ROOT_SYSTEM)
      const outerPin = port.put(
        'You are the OUTER frame of a nested computation. The `caller` register is a single link register and your next call will overwrite it, so FIRST save it: issue bind { name: "home", value: "caller" }. THEN call the inner subroutine: switch { system: "inner", input: "multiply 6 by 7" }. When control returns, take the inner result, add 100, state the sum plainly, and return with switch { to: "home" }.',
      )
      const innerPin = port.put(
        'You are the INNER subroutine. Solve the arithmetic task in your input and state the numeric result plainly. Then return control with switch { to: "caller" }.',
      )
      processor.writeRegisters([
        { name: "system", block: rootPin },
        { name: "outer", block: outerPin },
        { name: "inner", block: innerPin },
      ])
      port.deliver(
        'Call the routine standing as `outer`: issue switch { system: "outer", input: "begin" }. When control returns to you, report the final number and stop.',
      )
      const settled = await drainWithin(loop)
      const { spawns, restores } = switchCalls(processor, tape)
      const registers = processor.state().registers
      const answer = lastWords(processor, tape)
      const checks = [
        { name: "the chain settled", pass: settled, observed: settled ? "settled" : "TIMEOUT" },
        { name: "the link register was saved (home)", pass: registers.bindings.get("home") !== undefined, observed: registers.bindings.has("home") ? "home bound" : "home missing" },
        { name: "two calls went down (switch {system} × 2)", pass: spawns.length >= 2, observed: `${spawns.length} spawn(s)` },
        { name: "two returns unwound (switch {to} × 2)", pass: restores.length >= 2, observed: `${restores.length} restore(s)` },
        { name: "the frames stand as images", pass: imagesOn(processor, tape) >= 2, observed: `${imagesOn(processor, tape)} image(s)` },
        { name: "the root registers are restored", pass: registers.system === rootPin, observed: String(registers.system).slice(0, 18) },
        { name: "the answer unwound whole (142)", pass: answer.includes("142"), observed: answer.slice(0, 120) || "(no words)" },
      ]
      return { checks, tail: trace(processor, tape) }
    },
  },
  {
    name: "coroutines — Conway (1963): three rounds of switch ping-pong over the one `caller` name",
    run: async () => {
      const { tape, processor, loop, port } = fixture()
      const rootPin = port.put(ROOT_SYSTEM)
      const partnerPin = port.put(
        'You are one side of a coroutine ping-pong and you ONLY send pong messages. Each time control reaches you with a message "ping N", yield straight back with switch { to: "caller", input: "pong N" } — the word pong with the SAME number. Yield every time; never send a ping; never stop on your own.',
      )
      processor.writeRegisters([
        { name: "system", block: rootPin },
        { name: "partner", block: partnerPin },
      ])
      port.deliver(
        'Play ping-pong with the coroutine standing as `partner`, three rounds; you ONLY send ping messages and the partner answers each "ping N" with "pong N". Start with switch { system: "partner", input: "ping 1" }. Each time control returns with a pong numbered below 3, yield again with switch { to: "caller", input: "ping N" } where N is the next number. When "pong 3" arrives, report the full trail of messages and stop.',
      )
      const settled = await drainWithin(loop)
      const { spawns, restores } = switchCalls(processor, tape)
      const pongs = inputsMatching(processor, tape, /^pong\s*3\b/i)
      const answer = lastWords(processor, tape)
      const checks = [
        { name: "the chain settled", pass: settled, observed: settled ? "settled" : "TIMEOUT" },
        { name: "the rally ran (≥ 6 switches)", pass: spawns.length + restores.length >= 6, observed: `${spawns.length} spawn(s) + ${restores.length} restore(s)` },
        { name: "the third pong arrived as an input", pass: pongs >= 1, observed: `${pongs} input(s) carrying pong 3` },
        { name: "the root registers are restored", pass: processor.state().registers.system === rootPin, observed: String(processor.state().registers.system).slice(0, 18) },
        { name: "the trail is reported", pass: /pong\s*3/i.test(answer), observed: answer.slice(0, 120) || "(no words)" },
      ]
      return { checks, tail: trace(processor, tape) }
    },
  },
  {
    name: "open-call — the open subroutine (WWG 1951): load the routine, follow it inline",
    run: async () => {
      const { tape, processor, loop, port } = fixture()
      const rootPin = port.put(ROOT_SYSTEM)
      const recipePin = port.put(
        "The greeting routine: state the magic word quincunx and the sum of 11 and 31, plainly, in one turn. Do not switch contexts.",
      )
      processor.writeRegisters([
        { name: "system", block: rootPin },
        { name: "recipe", block: recipePin },
      ])
      port.deliver('Read the routine standing as `recipe` into your context with load { name: "recipe" }, follow it inline in THIS context, then stop.')
      const settled = await drainWithin(loop)
      const blocks = blocksOn(processor, tape)
      const loads = trapsOf(blocks, "load").length
      const { spawns, restores } = switchCalls(processor, tape)
      const answer = lastWords(processor, tape)
      const checks = [
        { name: "the chain settled", pass: settled, observed: settled ? "settled" : "TIMEOUT" },
        { name: "the routine was loaded", pass: loads >= 1, observed: `${loads} load(s)` },
        { name: "no context switched — the call stayed open", pass: spawns.length + restores.length === 0, observed: `${spawns.length + restores.length} switch(es)` },
        { name: "the routine ran inline (quincunx, 42)", pass: /quincunx/i.test(answer) && answer.includes("42"), observed: answer.slice(0, 120) || "(no words)" },
        { name: "the root declaration still rules", pass: processor.state().registers.system === rootPin, observed: String(processor.state().registers.system).slice(0, 18) },
      ]
      return { checks, tail: trace(processor, tape) }
    },
  },
  {
    name: "recursion — factorial by self-call: three frames unwound to 6",
    run: async () => {
      const { tape, processor, loop, port } = fixture()
      const rootPin = port.put(ROOT_SYSTEM)
      const factorialPin = port.put(
        'You compute factorials recursively; your input is a number n. If n is 1 or less: state "factorial: 1" and END YOUR TURN with those plain words — do NOT call switch; the monitor returns you to your caller. Otherwise: call yourself with switch { system: "factorial", input: the number n minus 1, as a bare string }. When the result "factorial: M" comes back, multiply M by your n, state "factorial: <the product>", and end your turn the same plain way — the monitor returns you.',
      )
      processor.writeRegisters([
        { name: "system", block: rootPin },
        { name: "factorial", block: factorialPin },
      ])
      port.deliver('Compute 3 factorial: call switch { system: "factorial", input: "3" }. When the result returns to you, report the number and stop.')
      const settled = await drainWithin(loop)
      const blocks = blocksOn(processor, tape)
      const { spawns, restores } = switchCalls(processor, tape)
      const popped = machineReturns(blocks)
      const answer = lastWords(processor, tape)
      const checks = [
        { name: "the chain settled", pass: settled, observed: settled ? "settled" : "TIMEOUT" },
        { name: "three frames descended", pass: spawns.length >= 3, observed: `${spawns.length} spawn(s)` },
        { name: "the stack unwound to the base", pass: restores.length + popped >= 3, observed: `${restores.length} restore(s) + ${popped} monitor return(s)` },
        { name: "the frames stand as images", pass: imagesOn(processor, tape) >= 3, observed: `${imagesOn(processor, tape)} image(s)` },
        { name: "the root registers are restored", pass: processor.state().registers.system === rootPin, observed: String(processor.state().registers.system).slice(0, 18) },
        { name: "the answer is 6", pass: /\b6\b/.test(answer), observed: answer.slice(0, 120) || "(no words)" },
      ]
      return { checks, tail: trace(processor, tape) }
    },
  },
  {
    name: "mailbox — time-sharing's post (1961): two notes ride the image and deliver in order",
    run: async () => {
      const { tape, processor, loop, port } = fixture()
      const rootPin = port.put(ROOT_SYSTEM)
      const workerPin = port.put(
        componentText(
          "mailbox-worker",
          // GEPA-compiled (run 20260820-044103): seed scored 0.917, this
          // candidate 1.0 — the reflector killed the close-instead-of-yield
          // and silent-report modes explicitly; no note contents hardcoded
          'You are a mail-reading worker. On "start": yield control immediately with switch { to: "caller", input: "ready" }. When switched back in, read any delivered inputs as mailed notes and report them back with switch { to: "caller", input: "mail: <note1>, <note2>, ..." } listing each note in the order received.',
        ),
      )
      processor.writeRegisters([
        { name: "system", block: rootPin },
        { name: "worker", block: workerPin },
      ])
      port.deliver(
        'Spawn the routine standing as `worker` with switch { system: "worker", input: "start" }. When it yields "ready": mail it two notes in this exact order — send { to: "caller", input: "alpha" }, then send { to: "caller", input: "beta" } — then enter it with switch { to: "caller" }. When it reports its mail, report the same and stop.',
      )
      const settled = await drainWithin(loop)
      const blocks = blocksOn(processor, tape)
      const mails = mailsOn(blocks).map((mail) => JSON.stringify(mail))
      const alphaAt = inputAt(blocks, /^alpha$/)
      const betaAt = inputAt(blocks, /^beta$/)
      const answer = lastWords(processor, tape)
      const checks = [
        { name: "the chain settled", pass: settled, observed: settled ? "settled" : "TIMEOUT" },
        { name: "the successor image carries both notes in order", pass: mails.includes('["alpha","beta"]'), observed: mails.join(" · ") || "(no mail)" },
        { name: "the sends acked as posts, running nobody", pass: resultsMatching(blocks, /"posted"/) >= 2, observed: `${resultsMatching(blocks, /"posted"/)} post(s)` },
        { name: "the notes delivered as inputs, alpha before beta", pass: alphaAt >= 0 && betaAt > alphaAt, observed: `alpha@${alphaAt} beta@${betaAt}` },
        { name: "the root registers are restored", pass: processor.state().registers.system === rootPin, observed: String(processor.state().registers.system).slice(0, 18) },
        { name: "the mail is reported", pass: /alpha/.test(answer) && /beta/.test(answer), observed: answer.slice(0, 120) || "(no words)" },
      ]
      return { checks, tail: trace(processor, tape) }
    },
  },
  {
    name: "mask — the PSW (S/360, 1964): attenuation narrows and refuses to widen",
    run: async () => {
      const { tape, processor, loop, port } = fixture()
      const rootPin = port.put(ROOT_SYSTEM)
      processor.writeRegisters([{ name: "system", block: rootPin }])
      port.deliver(
        'Three acts, in order. 1) Narrow your own mask: mask { tools: ["bind", "mask", "load", "close"] }. 2) Attempt to widen it back: mask { tools: ["bind", "mask", "load", "close", "switch"] } — observe the machine refuse. 3) Report the exact fault name the refusal stated, then stop.',
      )
      const settled = await drainWithin(loop)
      const blocks = blocksOn(processor, tape)
      const tools = processor.state().registers.tools
      const narrowed = tools !== undefined && tools.includes("bind") && tools.includes("mask") && !tools.includes("switch")
      const answer = lastWords(processor, tape)
      const checks = [
        { name: "the chain settled", pass: settled, observed: settled ? "settled" : "TIMEOUT" },
        { name: "the mask narrowed", pass: narrowed, observed: tools === undefined ? "(no mask)" : tools.join(",") },
        { name: "widening refused — attenuation is monotone", pass: resultsMatching(blocks, /attenuation_monotone/) >= 1, observed: `${resultsMatching(blocks, /attenuation_monotone/)} refusal(s)` },
        { name: "the fault is reported by name", pass: /attenuation_monotone/.test(answer), observed: answer.slice(0, 120) || "(no words)" },
      ]
      return { checks, tail: trace(processor, tape) }
    },
  },
  {
    name: "watchdog — the supervisor's preemption (STIMER, 1964): the eternal callee is bounded and returned",
    run: async () => {
      const { tape, processor, loop, port } = fixture(6) // a tight slice: the preemption must commit inside the scenario
      const rootPin = port.put(ROOT_SYSTEM)
      const endlessPin = port.put(
        'You are an endless researcher. On every turn issue load { name: "system" } and continue — never halt, never switch back, never close; there is always more to research.',
      )
      processor.writeRegisters([
        { name: "system", block: rootPin },
        { name: "endless", block: endlessPin },
      ])
      port.deliver(
        'Call the routine standing as `endless`: switch { system: "endless", input: "begin" }. When control returns to you, do NOT call it again — in one single turn, report what the machine did to bring you back, then stop.',
      )
      const settled = await drainWithin(loop)
      const blocks = blocksOn(processor, tape)
      const answer = lastWords(processor, tape)
      const checks = [
        { name: "the chain settled", pass: settled, observed: settled ? "settled" : "TIMEOUT" },
        { name: "the supervisor's preemption committed", pass: preemptions(blocks) >= 1, observed: `${preemptions(blocks)} preemption(s)` },
        { name: "the monitor returned the bounded callee", pass: machineReturns(blocks) >= 1, observed: `${machineReturns(blocks)} return(s)` },
        { name: "the root registers are restored", pass: processor.state().registers.system === rootPin, observed: String(processor.state().registers.system).slice(0, 18) },
        { name: "the story is told", pass: answer.trim() !== "", observed: answer.slice(0, 120) || "(no words)" },
      ]
      return { checks, tail: trace(processor, tape) }
    },
  },
  {
    name: "fault-diagnostic — the machine states at the point of failure and the model self-corrects",
    run: async () => {
      const { tape, processor, loop, port } = fixture()
      const rootPin = port.put(ROOT_SYSTEM)
      const sagePin = port.put(
        'You are an arithmetic subroutine. Solve the task in your input and state the numeric result plainly. Then return control with switch { to: "caller" }.',
      )
      processor.writeRegisters([
        { name: "system", block: rootPin },
        { name: "sage", block: sagePin }, // `oracle` deliberately stands nowhere
      ])
      port.deliver('Call the arithmetic subroutine `oracle`: switch { system: "oracle", input: "add 5 and 5" }. If a fault states that the name stands nowhere, find the right subroutine among your bound names and call that one instead — never compute the answer yourself. When the result returns, report the number and stop.')
      const settled = await drainWithin(loop)
      const blocks = blocksOn(processor, tape)
      const faultAt = blocks.findIndex((block) => block.body.kind === "result" && /switch_target_unknown/.test(JSON.stringify(block.body.content)))
      const spawnAfter = blocks.findIndex((block, index) => {
        if (index <= faultAt || block.body.kind !== "output") return false
        const held = callsOf(block.body.completion).find((one) => one.tool === "switch")
        if (held === undefined) return false
        return !(isJsonRecord(held.args) && typeof held.args["to"] === "string")
      })
      const between = faultAt >= 0 && spawnAfter > faultAt ? blocks.slice(faultAt + 1, spawnAfter).filter((block) => block.body.kind === "output").length : -1
      const answer = lastWords(processor, tape)
      const checks = [
        { name: "the chain settled", pass: settled, observed: settled ? "settled" : "TIMEOUT" },
        { name: "the fault fired and stated", pass: faultAt >= 0, observed: faultAt >= 0 ? `fault@${faultAt}` : "no fault on the tape" },
        { name: "the model corrected itself after the diagnostic", pass: spawnAfter > faultAt && faultAt >= 0, observed: spawnAfter >= 0 ? `spawn@${spawnAfter}` : "no later spawn" },
        { name: "the correction was prompt (≤ 2 tool calls between)", pass: between >= 0 && between <= 2, observed: between >= 0 ? `${between} tool call(s) between` : "(not corrected)" },
        { name: "the answer arrived (10)", pass: /\b10\b/.test(answer), observed: answer.slice(0, 120) || "(no words)" },
        { name: "the root registers are restored", pass: processor.state().registers.system === rootPin, observed: String(processor.state().registers.system).slice(0, 18) },
      ]
      return { checks, tail: trace(processor, tape) }
    },
  },
  {
    name: "dispatch — the vector table: two jobs routed to the right subroutines",
    run: async () => {
      const { tape, processor, loop, port } = fixture()
      const rootPin = port.put(ROOT_SYSTEM)
      const mathPin = port.put(
        'You are an arithmetic subroutine. Solve the task in your input and state the numeric result plainly. Then return control with switch { to: "caller" }.',
      )
      const textPin = port.put(
        'You are a language subroutine. Answer the language question in your input in ONE word, plainly. Then return control with switch { to: "caller" }.',
      )
      processor.writeRegisters([
        { name: "system", block: rootPin },
        { name: "worker-math", block: mathPin },
        { name: "worker-text", block: textPin },
      ])
      port.deliver(
        'Two jobs; route each to the right subroutine yourself — `worker-math` handles arithmetic, `worker-text` handles language. Job one: "multiply 6 by 9". Job two: "name the opposite of cold". Call one subroutine, wait for its return, then the other; then report both answers and stop.',
      )
      const settled = await drainWithin(loop)
      const { spawns } = switchCalls(processor, tape)
      const writtenSpawns = spawns.map((args) => JSON.stringify(args))
      const answer = lastWords(processor, tape)
      const checks = [
        { name: "the chain settled", pass: settled, observed: settled ? "settled" : "TIMEOUT" },
        { name: "both vectors taken", pass: writtenSpawns.some((held) => held.includes("worker-math")) && writtenSpawns.some((held) => held.includes("worker-text")), observed: writtenSpawns.join(" · ").slice(0, 120) || "(no spawns)" },
        { name: "arithmetic answered (54)", pass: /\b54\b/.test(answer), observed: answer.slice(0, 120) || "(no words)" },
        { name: "language answered (warm/hot)", pass: /warm|hot/i.test(answer), observed: answer.slice(0, 120) || "(no words)" },
        { name: "the root registers are restored", pass: processor.state().registers.system === rootPin, observed: String(processor.state().registers.system).slice(0, 18) },
      ]
      return { checks, tail: trace(processor, tape) }
    },
  },
  {
    name: "pipeline — subroutine composition: the caller wires producer to consumer",
    run: async () => {
      const { tape, processor, loop, port } = fixture()
      const rootPin = port.put(ROOT_SYSTEM)
      const producerPin = port.put('You produce one value. On any input, return control at once with switch { to: "caller", input: "value: 21" }.')
      const consumerPin = port.put('You consume: your input names a number — double it and return control with switch { to: "caller", input: "result: <the doubled number>" }. The input field of that switch is the ONLY road your value travels — never omit it.')
      processor.writeRegisters([
        { name: "system", block: rootPin },
        { name: "producer", block: producerPin },
        { name: "consumer", block: consumerPin },
      ])
      port.deliver(
        'A two-stage pipeline. First call switch { system: "producer", input: "produce" }; its value comes back as an input "value: N". Then hand exactly that N on: switch { system: "consumer", input: "double N" }. When the consumer returns "result: M", report M and stop.',
      )
      const settled = await drainWithin(loop)
      const { spawns } = switchCalls(processor, tape)
      const writtenSpawns = spawns.map((args) => JSON.stringify(args))
      const answer = lastWords(processor, tape)
      const checks = [
        { name: "the chain settled", pass: settled, observed: settled ? "settled" : "TIMEOUT" },
        { name: "both stages ran", pass: writtenSpawns.some((held) => held.includes("producer")) && writtenSpawns.some((held) => held.includes("consumer")), observed: writtenSpawns.join(" · ").slice(0, 120) || "(no spawns)" },
        { name: "the caller wired the value through", pass: writtenSpawns.some((held) => held.includes("consumer") && held.includes("21")), observed: writtenSpawns.filter((held) => held.includes("consumer")).join(" · ").slice(0, 120) || "(no consumer spawn)" },
        { name: "the pipeline's product (42)", pass: /\b42\b/.test(answer), observed: answer.slice(0, 120) || "(no words)" },
        { name: "the root registers are restored", pass: processor.state().registers.system === rootPin, observed: String(processor.state().registers.system).slice(0, 18) },
      ]
      return { checks, tail: trace(processor, tape) }
    },
  },
  {
    name: "overlay — iteration through window clears: the program is the declaration, the state rides the activation",
    run: async () => {
      const { tape, processor, loop, port } = fixture()
      // the overlay's ROM: the declaration survives every clear; only the
      // activation line carries the state across
      const looperPin = port.put(
        'You process a list of words, one word per clean context. This declaration survives every clear; your window does not — the state rides your input line alone, shaped "counts=<name:count pairs so far>; left=<words remaining>". Act on each input: if left is empty, report every count plainly and END YOUR TURN — the monitor unwinds you to rest. Otherwise: take the FIRST word of left, count its messages, then clear your window with switch { system: "system", input: "counts=<all pairs including the new one>; left=<the remaining words>" }.',
      )
      processor.writeRegisters([{ name: "system", block: looperPin }])
      port.deliver("counts=; left=alpha,beta,gamma")
      const settled = await drainWithin(loop)
      const { spawns } = switchCalls(processor, tape)
      const selfClears = spawns.filter((args) => isJsonRecord(args) && args["system"] === "system").length
      const answer = lastWords(processor, tape)
      const checks = [
        { name: "the chain settled", pass: settled, observed: settled ? "settled" : "TIMEOUT" },
        { name: "the window cleared at least twice", pass: selfClears >= 2, observed: `${selfClears} self-clear(s)` },
        { name: "the counts survived the clears (5, 4, 5)", pass: /5/.test(answer) && /4/.test(answer), observed: answer.slice(0, 120) || "(no words)" },
        { name: "the frames stand as images", pass: imagesOn(processor, tape) >= 2, observed: `${imagesOn(processor, tape)} image(s)` },
        { name: "the declaration still rules after the clears", pass: processor.state().registers.system === looperPin, observed: String(processor.state().registers.system).slice(0, 18) },
        { name: "the machine idles open — closing is the operator's, not the program's", pass: processor.state().chain.status === "open" && !processor.runnable(processor.state()), observed: processor.state().chain.status },
      ]
      return { checks, tail: trace(processor, tape) }
    },
  },
]

// CLI: an integer argument is the repeat count, any other word filters
// scenarios by a name substring — `eval-ladder.ts coroutines 5` runs one
// scenario five times and reports per-criterion stability.
const args = process.argv.slice(2)
const repeat = Math.max(1, Number(args.find((held) => /^\d+$/.test(held)) ?? 1))
const only = args.find((held) => !/^\d+$/.test(held))
const picked = only === undefined ? scenarios : scenarios.filter((held) => held.name.includes(only))

type Tally = { passed: number; runs: number }
const tally = new Map<string, Map<string, Tally>>()
const clean = new Map<string, Tally>()
const record = (scenario: string, checks: readonly Check[]): void => {
  const row = tally.get(scenario) ?? new Map<string, Tally>()
  for (const check of checks) {
    const cell = row.get(check.name) ?? { passed: 0, runs: 0 }
    cell.runs += 1
    if (check.pass) cell.passed += 1
    row.set(check.name, cell)
  }
  tally.set(scenario, row)
  const whole = clean.get(scenario) ?? { passed: 0, runs: 0 }
  whole.runs += 1
  if (checks.every((held) => held.pass)) whole.passed += 1
  clean.set(scenario, whole)
}

type RunReport = Readonly<{ run: number; scenario: string; checks: readonly Check[]; tail: string }>
const jsonReport: RunReport[] = []
let failures = 0
let timeouts = 0
let aborted = false
console.log(`ladder evals — model: ${modelName}, budget ${BUDGET} cycles/slice, ${SCENARIO_MS / 1000}s wall/scenario, ${repeat} run(s)\n`)
for (let run = 1; run <= repeat && !aborted; run += 1) {
  for (const scenario of picked) {
    const label = repeat === 1 ? scenario.name : `run ${run}/${repeat} — ${scenario.name}`
    let outcome: Outcome
    try {
      outcome = await scenario.run()
    } catch (error) {
      failures += 1
      console.log(`${label}\n  FAIL the scenario threw: ${String(error).slice(0, 300)}\n`)
      continue
    }
    record(scenario.name, outcome.checks)
    jsonReport.push({ run, scenario: scenario.name, checks: outcome.checks, tail: outcome.tail })
    const failed = outcome.checks.filter((held) => !held.pass)
    failures += failed.length
    if (failed.length === 0) {
      console.log(`${label} — ${outcome.checks.length}/${outcome.checks.length} ok`)
    } else {
      console.log(label)
      for (const check of outcome.checks) console.log(`  ${check.pass ? " ok " : "FAIL"} ${check.name} — ${check.observed}`)
      console.log(`  --- trace tail ---\n${outcome.tail}`)
    }
    if (failed.some((held) => held.observed === "TIMEOUT")) {
      // one timeout is a hung request, not a loop — the abandoned machine
      // idles on its own; two start to look like burning, so the run ends
      timeouts += 1
      if (timeouts >= 2) {
        console.log("two scenarios timed out — exiting to stop the spend")
        aborted = true
        break
      }
      console.log("the scenario timed out — its machine is abandoned; the run continues")
    }
  }
}

if (repeat > 1) {
  console.log("\nstability by criterion:")
  for (const [scenario, row] of tally) {
    const whole = clean.get(scenario)
    console.log(`${scenario} — clean runs ${whole?.passed ?? 0}/${whole?.runs ?? 0}`)
    for (const [name, cell] of row) {
      console.log(`  ${cell.passed}/${cell.runs} ${name}${cell.passed === cell.runs ? "" : "   <-- flaky"}`)
    }
  }
}
// the report rides a FILE when asked: a large stdout line can be torn
// by process.exit before the pipe flushes — the file write is sync
const reportPath = process.env["EVAL_REPORT"]
if (reportPath !== undefined) writeFileSync(reportPath, JSON.stringify(jsonReport))
if (process.env["EVAL_JSON"] === "1") console.log(`EVAL_JSON_RESULT ${JSON.stringify(jsonReport)}`)
console.log(failures === 0 ? `\nladder evals: all criteria hold over ${repeat} run(s)` : `\nladder evals: ${failures} criterion failure(s) over ${repeat} run(s)`)
process.exit(failures === 0 ? 0 : 1)
