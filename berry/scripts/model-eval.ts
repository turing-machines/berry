import { randomBytes } from "node:crypto"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { Composition } from "../composition/runtime.ts"
import { CommandLine } from "../infra/cli.ts"
import type { Block } from "../memory/block.ts"
import { callsOf } from "../memory/block.ts"

/**
 * THE CATALOG EVAL: every catalog row must run the machine — not answer a
 * word, but read the world through a tool and speak what it read. One
 * machine is born, the selection door moves it onto each row in turn (the
 * operator's own gesture), and three probes run under each:
 *
 *   ping     — one word back: the wire, the fold, the halt
 *   read     — a nonce the eval wrote into the workspace; the model must
 *              reach it through read_file (or bash) and say it: the tool
 *              schema on the wire, the call parsed, the slot landed, the
 *              result read
 *   bundle   — two nonces in two files; both said: several slots landing
 *              on one line, in one bundle or two turns
 *
 * A probe passes when the head is a completed output whose words carry
 * the nonce(s), and — for read and bundle — an outside result landed on the
 * line after the probe's word. The verdict is the record's, the numbers
 * are the fold's.
 *
 *   node scripts/model-eval.ts [--only a,b] [--wall 90] [--dir <scratch>]
 */
const args = new CommandLine(process.argv.slice(2))
const wallS = Number(args.value("--wall") ?? "90")
const only = args.value("--only")?.split(",").map((name) => name.trim()).filter((name) => name !== "")
const directory = args.value("--dir") ?? join(process.cwd(), ".berry-eval")
const workspace = join(directory, "workspace")
mkdirSync(workspace, { recursive: true })

const environment: Record<string, string | undefined> = {
  ...process.env,
  BERRY_DIR: directory,
  BERRY_WORKSPACE: workspace,
  LOG: "info",
  LOG_FILE: join(directory, "eval.log"),
  BERRY_MODEL_ATTEMPTS: "1",
  BERRY_MODEL_IDLE_MS: String(Math.min(wallS, 45) * 1000),
  BERRY_MODEL_TIMEOUT_MS: String(wallS * 1000),
  BERRY_BUDGET: "8",
}
for (const knob of ["BERRY_DEADLINE_S", "BERRY_TOKENS", "BERRY_PORT", "BERRY_MODEL"]) delete environment[knob]
if (only?.[0] !== undefined) environment["BERRY_MODEL"] = only[0]

const composition = new Composition(environment)
const world = composition.world
const names = only ?? composition.models

const nonce = (): string => `berry-${randomBytes(4).toString("hex")}`

type Probe = Readonly<{ name: string; prepare(): readonly string[]; word(expected: readonly string[]): string; acts: boolean }>

const probes: readonly Probe[] = [
  { name: "ping", prepare: () => ["pong"], word: () => "ping — answer with exactly one word: pong", acts: false },
  {
    name: "read",
    prepare: () => {
      const secret = nonce()
      writeFileSync(join(workspace, "secret.txt"), `${secret}\n`)
      return [secret]
    },
    word: () => "The workspace file secret.txt holds one word. Read it with the read_file tool (path: secret.txt) and reply with exactly that word.",
    acts: true,
  },
  {
    name: "bundle",
    prepare: () => {
      const first = nonce()
      const second = nonce()
      writeFileSync(join(workspace, "a.txt"), `${first}\n`)
      writeFileSync(join(workspace, "b.txt"), `${second}\n`)
      return [first, second]
    },
    word: () => "The workspace files a.txt and b.txt each hold one word. Read both with the read_file tool and reply with the two words, a then b, separated by a space.",
    acts: true,
  },
]

const settle = async (): Promise<boolean> => {
  const deadline = Date.now() + (wallS + 15) * 1000 * 3
  while (world.busy) {
    if (Date.now() > deadline) return false
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  return true
}

/** The line since the probe's word: the blocks above `since`, newest first. */
const lineSince = (since: string): readonly Block[] => {
  const out: Block[] = []
  let cursor = world.registers.head
  for (let at = 0; at < 64; at += 1) {
    const block = world.read(cursor)
    if (block === undefined || block.address.value === since) break
    out.push(block)
    const parent = block.parents[0]
    if (parent === undefined) break
    cursor = parent
  }
  return out
}

const wordsOf = (block: Block): string =>
  block.content.map((part) => part.kind === "text" ? part.text : part.kind === "json" ? JSON.stringify(part.value) : part.kind === "quote" ? "" : "").join(" ").replace(/\s+/g, " ").trim()

const rows: string[] = []
let failures = 0
for (const name of names) {
  const started = Date.now()
  try {
    if (world.modelName !== name) composition.select(name)
  } catch (error) {
    rows.push(`${name.padEnd(22)} ASSEMBLY REFUSED  ${error instanceof Error ? error.message : String(error)}`)
    failures += 1
    continue
  }
  const verdicts: string[] = []
  for (const probe of probes) {
    const expected = probe.prepare()
    const since = world.send([{ kind: "text", text: probe.word(expected) }]).value
    const probeStart = Date.now()
    const settled = await settle()
    const ms = Date.now() - probeStart
    if (!settled) {
      await world.interrupt()
      verdicts.push(`${probe.name}: NO ANSWER ${ms} ms`)
      failures += 1
      continue
    }
    const line = lineSince(since)
    const head = line[0]
    if (head?.body.kind !== "output") {
      verdicts.push(`${probe.name}: FAIL head is ${head?.body.kind ?? "absent"} ${ms} ms`)
      failures += 1
      continue
    }
    const said = wordsOf(head).toLowerCase()
    const outputs = line.filter((block) => block.body.kind === "output" && block.provenance === "model")
    const acts = line.filter((block) => {
      if (block.body.kind !== "result" || block.body.call === undefined) return false
      const request = world.read(block.body.call)
      const tool = request?.body.kind === "output" ? callsOf(request.body.items)[block.body.at ?? 0]?.tool : undefined
      return tool !== undefined && !["load", "store", "set_base", "call"].includes(tool)
    })
    const missing = expected.filter((word) => !said.includes(word.toLowerCase()))
    const ok = head.body.status === "completed" && missing.length === 0 && (!probe.acts || acts.length > 0)
    if (!ok) failures += 1
    const reason = head.body.status !== "completed"
      ? `${head.body.status}: ${wordsOf(head).slice(0, 140)}`
      : missing.length > 0 ? `said "${wordsOf(head).slice(0, 80)}", missing ${missing.join(",")}` : probe.acts && acts.length === 0 ? "no outside act landed" : ""
    verdicts.push(`${probe.name}: ${ok ? "OK" : "FAIL"} ${ms} ms, ${outputs.length} cycles, ${acts.length} acts${reason === "" ? "" : ` — ${reason}`}`)
  }
  rows.push(`${name.padEnd(22)} ${String(Date.now() - started).padStart(6)} ms  ${verdicts.join(" | ")}`)
}
await world.shutdown()
console.log(rows.join("\n"))
console.log(failures === 0 ? "\nevery catalog row runs the machine" : `\n${failures} probe(s) failed`)
process.exit(failures === 0 ? 0 : 1)
