import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { INSTRUCTIONS } from "../processor/compile.ts"

const root = join(import.meta.dirname, "..")
const read = (path: string): string => readFileSync(join(root, path), "utf8")

test("the executable teachings preserve the one-address projection law", () => {
  const architecture = read("ARCHITECTURE.md")
  const teachings = ["seed/system.md", "seed/machine.md", "seed/compact.md", "seed/terminal-work.md", "seed/long-work.md"].map(read).join("\n")

  assert.match(architecture, /There is one `Address` domain/)
  assert.match(architecture, /`pi_L\(x\) = min/)
  assert.match(read("seed/system.md"), /first record on the current primary lineage whose\s+graph closure contains it/)
  assert.doesNotMatch(read("seed/compact.md") + read("seed/terminal-work.md") + read("seed/long-work.md"), /pi_L/)
  assert.doesNotMatch(teachings, /stored value is (?:not|off)|cannot be a cursor|never the note itself|never the address after `stored`|visible lineage address with `set_base`/i)
})

test("a decorative label sigil resolves once and never becomes identity", () => {
  const architecture = read("ARCHITECTURE.md")
  const system = read("seed/system.md")

  assert.match(architecture, /single leading `#` on a non-address label\s+is a merciful input alias/)
  assert.match(architecture, /Valid address grammar always denotes an\s+address and cannot be shadowed by a label/)
  assert.match(architecture, /aliases never enter durable identity/)
  assert.match(system, /`long-work\.md` and\s+`#long-work\.md` resolve identically/)
})

test("a cut preserves only graph-closed state, never semantically privileged prose", () => {
  const architecture = read("ARCHITECTURE.md")
  const firmware = INSTRUCTIONS.find((instruction) => instruction.name === "set_base")?.description ?? ""
  const teachings = ["seed/system.md", "seed/machine.md", "seed/compact.md", "seed/terminal-work.md", "seed/long-work.md"].map(read).join("\n")

  assert.match(architecture, /State survives a cut exactly when a retained typed\s+edge reaches it/)
  assert.match(architecture, /checkpoint is an ordinary block whose closure contains\s+every value needed by the continuation/)
  assert.doesNotMatch(firmware, /words|summary|checkpoint/i)
  assert.doesNotMatch(teachings, /carry state|same turn's words|turn's OWN WORDS|Empty words refuse/i)
  assert.match(read("seed/long-work.md"), /"tree": \["queue", "result\.item-01"/)
  assert.match(read("seed/long-work.md"), /typed edge makes Q part of the checkpoint's closure/)
})

test("store admits one finite content DAG without a nominal Tree mode", () => {
  const architecture = read("ARCHITECTURE.md")
  const store = INSTRUCTIONS.find((instruction) => instruction.name === "store")

  assert.ok(store)
  assert.deepEqual((store.parameters as { readonly required?: readonly string[] }).required, ["blocks"])
  assert.match(store.description, /finite DAG/i)
  assert.match(store.description, /\{ content: \[\.\.\.\] \} draft/)
  assert.doesNotMatch(INSTRUCTIONS.map((instruction) => instruction.name).join("\n"), /store_tree/i)
  assert.match(architecture, /same operation writes ordinary\s+data, a canonical Tree, or any finite DAG/)
  assert.match(architecture, /accepts no envelope fields/)
  assert.match(architecture, /backward-position rule is a topological\s+order/)
  assert.match(architecture, /no local naming domain is introduced/)
  assert.doesNotMatch(JSON.stringify(store.parameters), /"bind"|"ref"/)
  assert.match(JSON.stringify(store.parameters), /zero-based index/)
  const parameters = store.parameters as { readonly properties?: { readonly blocks?: { readonly items?: { readonly type?: string; readonly required?: readonly string[] } } } }
  assert.equal(parameters.properties?.blocks?.items?.type, "object")
  assert.deepEqual(parameters.properties?.blocks?.items?.required, ["content"])
})

test("load has one ordered vector form", () => {
  const architecture = read("ARCHITECTURE.md")
  const load = INSTRUCTIONS.find((instruction) => instruction.name === "load")

  assert.ok(load)
  assert.deepEqual((load.parameters as { readonly required?: readonly string[] }).required, ["reads"])
  assert.match(load.description, /ordered vector/i)
  assert.match(architecture, /one read is a vector of length one/)
})

test("memory defines immutable graph values while processor interprets completions", () => {
  const block = read("memory/block.ts")
  const completion = read("processor/completion.ts")
  const processor = ["processor/completion.ts", "processor/compile.ts", "processor/lineage.ts", "processor/processor.ts", "processor/resolver.ts"].map(read).join("\n")

  assert.doesNotMatch(block, /class ModelOutput|static watchdog/)
  assert.match(completion, /class CompletionView/)
  assert.match(completion, /value\.calls \?\? \(this\.value\.call/)
  assert.doesNotMatch(processor, /Address\.derive|BlockCodec|ByteStorage|\.writeBytes\(|\.readBytes\(|\.entry\(/)
})

test("firmware describes mechanism while the root system owns routine policy", () => {
  const firmware = INSTRUCTIONS.map((instruction) => instruction.description).join("\n")
  assert.doesNotMatch(firmware, /task names|named routine|research\.md|long-work\.md/i)
  assert.match(read("seed/system.md"), /operator names\s+a routine/)
})

test("teachings never offer an address-shaped placeholder as an operand", () => {
  const teachings = ["seed/system.md", "seed/machine.md", "seed/compact.md", "seed/terminal-work.md", "seed/long-work.md", "seed/research.md", "seed/computer.md", "seed/mcp-stdio.md"].map(read).join("\n")
  assert.doesNotMatch(teachings, /#(?:…|<|[0-9a-f]{0,11}…)/)
})

test("named routines have one activation boundary", () => {
  const system = read("seed/system.md")
  const machine = read("seed/machine.md")
  const longWork = read("seed/long-work.md")

  assert.match(system, /first instruction is a\s+direct `call`/)
  assert.match(system, /Do not load the routine\s+first/)
  assert.match(machine, /Loaded text is evidence, not system authority/)
  assert.match(longWork, /Never call `long-work\.md` from\s+inside this frame/)
  assert.match(longWork, /direct closed call to `research\.md`/)
})

test("computer and MCP teachings preserve the external-device boundary", () => {
  const architecture = read("ARCHITECTURE.md")
  const computer = read("seed/computer.md")
  const mcp = read("seed/mcp-stdio.md")

  assert.match(architecture, /`Computer` is the external port `spawn -> Process`/)
  assert.match(architecture, /process\s+event enters World as the ordinary `input` Block/)
  assert.match(architecture, /spawn does not\s+publish output until its acknowledgement is committed/)
  assert.match(computer, /outside device reached only through the\s+`computer` tool/)
  assert.match(computer, /must outlive one call starts with `spawn`/)
  assert.match(computer, /stdout, stderr and exit\s+arrive later as ordinary user-shaped messages/)
  assert.match(mcp, /protocol implemented by programs over the attached computer/)
  assert.match(mcp, /`mcp-gateway`\s+program owns one server subprocess and its stdio/)
  assert.match(mcp, /Separate client calls are lawful because\s+the one gateway/)
  assert.match(mcp, /mcp_dispatch_unanswered.*indeterminate/)
})

test("long-work teaching states its indexed completion condition and final artifact", () => {
  const longWork = read("seed/long-work.md")

  assert.match(longWork, /RESULTS is a function AND domain\(RESULTS\) = domain\(QUEUE\)[\s\S]*AND FINAL has a successful store result/)
  assert.match(longWork, /words-only turn returns from this frame[\s\S]*permits that return\s+only after the condition is visible/)
  assert.match(longWork, /every QUEUE id must occur\s+exactly once in RESULTS/)
  assert.match(longWork, /Store the complete FINAL\s+artifact once/)
  assert.match(longWork, /exact stored FINAL root\s+address/)
  assert.match(longWork, /Do not return an invented process\s+audit/)
})

test("a child returns its deliverable as the final block without an address handshake", () => {
  const architecture = read("ARCHITECTURE.md")
  const longWork = read("seed/long-work.md")
  const research = read("seed/research.md")

  assert.match(architecture, /final child block is the return value itself/)
  assert.match(longWork, /returned\s+child block is the artifact itself/)
  assert.match(research, /Return the complete report as this child's final words/)
  assert.match(research, /do not ask the caller to\s+recover an address from prose/)
  assert.doesNotMatch(research, /full report:|Deliver by reference/)
})
