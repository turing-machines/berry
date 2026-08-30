import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { CanonicalCodec } from "../memory/codec.ts"
import { INSTRUCTIONS } from "../processor/compile.ts"

const root = join(import.meta.dirname, "..")
const read = (path: string): string => readFileSync(join(root, path), "utf8")

test("the executable teachings preserve the one-address projection law", () => {
  const architecture = read("ARCHITECTURE.md")
  const teachings = ["seed/system.md", "seed/compact.md", "seed/computer.md", "seed/terminal-work.md"].map(read).join("\n")

  assert.match(architecture, /There is one `Address` domain/)
  assert.match(architecture, /`pi_L\(x\) = min/)
  assert.match(read("seed/system.md"), /first lineage Block whose graph\s+closure contains it/)
  assert.doesNotMatch(read("seed/compact.md") + read("seed/computer.md") + read("seed/terminal-work.md"), /pi_L/)
  assert.doesNotMatch(teachings, /stored value is (?:not|off)|cannot be a cursor|never the note itself|never the address after `stored`|visible lineage address with `set_base`/i)
})

test("a decorative label sigil resolves once and never becomes identity", () => {
  const architecture = read("ARCHITECTURE.md")
  const system = read("seed/system.md")

  assert.match(architecture, /single leading `#` on a non-address label\s+is a merciful input alias/)
  assert.match(architecture, /Valid address grammar always denotes an\s+address and cannot be shadowed by a label/)
  assert.match(architecture, /aliases never enter durable identity/)
  assert.match(system, /`research\.md` and\s+`#research\.md` resolve identically/)
})

test("a cut preserves only graph-closed state, never semantically privileged prose", () => {
  const architecture = read("ARCHITECTURE.md")
  const setBase = INSTRUCTIONS.find((instruction) => instruction.name === "set_base")?.description ?? ""
  const teachings = ["seed/system.md", "seed/compact.md", "seed/computer.md"].map(read).join("\n")

  assert.match(architecture, /State\s+survives exactly when a retained typed\s+edge reaches it/)
  assert.match(architecture, /checkpoint is an ordinary block whose closure contains\s+every value needed by the continuation/)
  assert.doesNotMatch(setBase, /words|summary|checkpoint/i)
  assert.doesNotMatch(teachings, /carry state|same turn's words|turn's OWN WORDS|Empty words refuse/i)
})

test("store admits one finite content DAG without a nominal Tree mode", () => {
  const architecture = read("ARCHITECTURE.md")
  const store = INSTRUCTIONS.find((instruction) => instruction.name === "store")

  assert.ok(store)
  assert.deepEqual((store.parameters as { readonly required?: readonly string[] }).required, ["blocks"])
  assert.match(store.description, /finite DAG/i)
  assert.match(store.description, /blocks is one ordered non-empty vector of drafts/)
  assert.match(store.description, /every draft contains one content vector/)
  assert.doesNotMatch(INSTRUCTIONS.map((instruction) => instruction.name).join("\n"), /store_tree/i)
  assert.match(architecture, /same operation writes ordinary\s+data, a canonical Tree, a canonical Sequence, or any finite DAG/)
  assert.match(architecture, /accepts no envelope fields/)
  assert.match(architecture, /backward-position rule is a topological\s+order/)
  assert.match(architecture, /no local naming domain is introduced/)
  assert.doesNotMatch(JSON.stringify(store.parameters), /"bind"|"ref"/)
  assert.match(JSON.stringify(store.parameters), /zero-based index/)
  const parameters = store.parameters as { readonly properties?: { readonly blocks?: { readonly type?: string; readonly items?: { readonly properties?: { readonly content?: { readonly type?: string; readonly items?: unknown } } } } } }
  assert.equal(parameters.properties?.blocks?.type, "array")
  assert.equal(parameters.properties?.blocks?.items?.properties?.content?.type, "array")
  assert.ok(parameters.properties?.blocks?.items?.properties?.content?.items !== undefined)
  assert.match(architecture, /normalizes both singletons to vectors and restores those Parts to\s+the preceding content vector before the output is committed/)
  assert.match(architecture, /Adjacency is the\s+only recoverable ownership proof/)
  assert.match(architecture, /a Part before the first draft is refused/)
  assert.match(architecture, /tolerant parser grammar is never expanded into the model schema/)
  assert.match(architecture, /resolved as a visible designation first/)
  assert.match(store.description, /tree is the label array itself, never an item wrapper/)
  assert.match(JSON.stringify(store.parameters), /"examples":\[\{"tree":\["item-01","item-02"\]\},\{"sequence":true\}\]/)
  assert.match(JSON.stringify(store.parameters), /"tree":\{"type":"array","items":\{"type":"string"\}\}/)
  assert.match(JSON.stringify(store.parameters), /"sequence":\{"const":true\}/)
  assert.match(architecture, /A JSON object key\s+named `tree` is the Tree discriminant and must occur in the first part/)
  assert.match(architecture, /Processor sorts those pairs by label before the output is committed/)
  assert.match(architecture, /Order is representation, not model semantics/)
  assert.match(architecture, /`store` returns only root names and never\s+implicitly reads arbitrary stored content/)
  assert.match(architecture, /returned root is a Tree, its\s+finite label-to-address table is part of that name and is rendered immediately/)
  assert.match(architecture, /before appending\s+any draft/)
  assert.match(read("seed/compact.md"), /manifest and its matching block parts belong to the same\s+content vector and share pair order/)
})

test("Sequence is an ordered graph arrangement, never another execution order", () => {
  const architecture = read("ARCHITECTURE.md")
  const definitions = INSTRUCTIONS.map((instruction) => instruction.name).join("\n")
  const store = INSTRUCTIONS.find((instruction) => instruction.name === "store")

  assert.ok(store)
  assert.doesNotMatch(definitions, /store_sequence|sequence_(?:get|slice|concat)/)
  assert.match(store.description, /Sequence starts with exactly/)
  assert.match(architecture, /canonical finite function `s : \[0,n\) -> Address`/)
  assert.match(architecture, /Zero-based positions\s+and length are derived and never stored/)
  assert.match(architecture, /repeated Addresses are meaningful/)
  assert.match(architecture, /never a second spelling of\s+primary lineage, call-slot order, or Payload chunking/)
})

test("tool parameters assert the Json domain instead of describing an absent type", () => {
  const architecture = read("ARCHITECTURE.md")
  const store = INSTRUCTIONS.find((instruction) => instruction.name === "store")
  const call = INSTRUCTIONS.find((instruction) => instruction.name === "call")
  const domain = /"type":\["null","boolean","number","string","array","object"\]/

  assert.ok(store)
  assert.ok(call)
  assert.deepEqual(CanonicalCodec.valueSchema.type, ["null", "boolean", "number", "string", "array", "object"])
  assert.match(JSON.stringify(store.parameters), domain)
  assert.match(JSON.stringify(call.parameters), domain)
  assert.match(JSON.stringify(call.parameters), /"argument"/)
  assert.doesNotMatch(JSON.stringify(call.parameters), /"input"/)
  assert.match(architecture, /Every parameter property carries an executable type assertion/)
  assert.match(architecture, /a `description`\s+is an annotation and never substitutes for type/)
})

test("the call argument teaches the address road and the child teaches the stored deliverable", () => {
  // the copy cascade's law: a judge once received three reports as 34k
  // re-typed characters because nothing taught that a named address
  // becomes a typed edge of the child's frame
  const call = INSTRUCTIONS.find((instruction) => instruction.name === "call")
  assert.ok(call)
  assert.match(JSON.stringify(call.parameters), /typed edge of the child's frame/)
  // the digest loophole: a model once "summarized" three reports into the
  // argument instead of copying them — the law names both spellings
  assert.match(JSON.stringify(call.parameters), /copying — or summarizing — a visible value's content into the argument is strictly worse/)
  assert.match(JSON.stringify(call.parameters), /takes base \\"base\\" instead/)
  const system = read("seed/system.md")
  assert.match(system, /name every input value by its exact visible\s+address/)
  assert.match(system, /store\s+a deliverable that must outlive your words and end naming its address/)
  // one copy ever exists: the handoff names the address, egress rides `from`
  assert.match(call.description, /exactly one copy ever exists/)
  assert.match(system, /a stored value is never re-typed/)
  const writeFile = read("world/files.ts")
  assert.match(writeFile, /an all-text data block, or a returned output's words/)
  // the re-derivation loophole: a judge under research.md once re-authored
  // a 20k-word report its grandchild had just returned — the final-words
  // law binds only the report this frame authors
  assert.match(read("seed/research.md"), /already stands as one\s+just-returned child value, never re-speak or re-derive it/)
  // the uniform form is the teaching: results land as they complete and
  // only the last landing wakes — nothing blocks, nothing suspends
  assert.match(system, /its\s+result lands on the record the moment it completes/)
  assert.match(system, /the last landing\s+wakes you with the whole bundle answered/)
})

test("load accepts natural point cardinality and records one form per operation", () => {
  const architecture = read("ARCHITECTURE.md")
  const load = INSTRUCTIONS.find((instruction) => instruction.name === "load")

  assert.ok(load)
  assert.deepEqual((load.parameters as { readonly required?: readonly string[] }).required, ["from"])
  assert.match(load.description, /one address or an ordered address vector/i)
  assert.match(load.description, /Repeated designations of the same resolved address collapse to their first position/)
  assert.match(load.description, /to is exclusive with offset and limit/)
  assert.match(architecture, /Resolution turns that vector into an ordered set/)
  assert.match(architecture, /empty\s+spelling of the optional `to` selector cannot denote an Address and normalizes to absence/)
  assert.match(architecture, /A bare point is canonically recorded\s+as a vector; a singleton vector with `to`, `offset`, or `limit` is recorded as a scalar/)
  assert.match(architecture, /`offset` is the pointwise map that reads one bounded text slice\s+from every selected Block/)
  assert.match(architecture, /A positive `limit` may reduce, but never enlarge,\s+that slice/)
  assert.match(architecture, /one selection supplied as a strict object or as its JSON string is\s+accepted after an exact visible string label fails to resolve/)
  assert.match(architecture, /result warns with the preferred top-level spelling/)
  assert.match(architecture, /never a count and never a request to follow arbitrary DAG edges/)
  assert.doesNotMatch(JSON.stringify(load.parameters), /"reads"/)
})

test("bare load denotes values while an offset page is a typed source continuation", () => {
  const architecture = read("ARCHITECTURE.md")
  assert.match(architecture, /A bare `load\(x\)` reads the value named by `x`/)
  assert.match(architecture, /a result Block names its carried typed values recursively/)
  assert.match(architecture, /`load\(x, offset\)` deliberately reads the\s+exact named Block's bounded representation/)
  assert.match(architecture, /first carried Block is the source/)
  assert.match(architecture, /Applying a later offset to that page receipt normalizes to the\s+source/)
  assert.match(architecture, /page is not zipped a second time/)
})

test("set_base follows the idempotence of lineage projection", () => {
  const architecture = read("ARCHITECTURE.md")
  assert.match(architecture, /Because `pi_L`\s+is idempotent, selecting the standing base succeeds/)
  assert.doesNotMatch(architecture + read("seed/system.md"), /standing base is refused|projection is the standing base is refused/)
})

test("the selected model card is the sole authority for processor windows", () => {
  const architecture = read("ARCHITECTURE.md")
  const compiler = read("processor/compile.ts")
  const processor = read("processor/processor.ts")
  const composition = read("composition/runtime.ts")

  assert.match(architecture, /required `context_window` and `max_output` token facts/)
  assert.match(architecture, /Processor has no model-size\s+fallback/)
  assert.doesNotMatch(compiler + processor, /contextWindow:\s*120_000|DEFAULT_OUTPUT_WINDOW|DEFAULT_LOAD_WINDOW/)
  assert.match(composition, /const inputWindow = modelEntry\.contextWindow - modelEntry\.maxOutput/)
  assert.match(composition, /contextWindow: inputWindow/)
  assert.match(composition, /outputWindow: modelEntry\.maxOutput/)
  assert.match(composition, /zipper: Math\.min\(inputWindow, modelEntry\.maxOutput\)/)
})

test("a scalar store block part denotes a transported value, not its receipt", () => {
  const architecture = read("ARCHITECTURE.md")
  const store = INSTRUCTIONS.find((instruction) => instruction.name === "store")

  assert.ok(store)
  assert.match(architecture, /same value projection governs a scalar `block` part of `store`/)
  assert.match(architecture, /result Block with exactly one carried\s+typed value denotes that value recursively/)
  assert.match(architecture, /plural result cannot inhabit one\s+scalar block part/)
  assert.match(store.description, /result receipt carrying exactly one value denotes that value recursively/)
})

test("register words are operand-local aliases, never a second durable address domain", () => {
  const architecture = read("ARCHITECTURE.md")
  const load = INSTRUCTIONS.find((instruction) => instruction.name === "load")

  assert.ok(load)
  assert.match(load.description, /register words head, base, tag and frame are accepted and recorded as their concrete addresses/)
  assert.match(architecture, /reserved register\s+designations at address-operand positions/)
  assert.match(architecture, /They do\s+not enter `Resolver`/)
  assert.match(architecture, /`call\.base` retains its two control\s+selectors/)
})

test("memory defines immutable graph values while processor interprets completions", () => {
  const architecture = read("ARCHITECTURE.md")
  const memory = read("memory/memory.ts")
  const graph = read("memory/graph.ts")
  const bundle = read("memory/bundle.ts")
  const block = read("memory/block.ts")
  const completion = read("processor/completion.ts")
  const processor = ["processor/completion.ts", "processor/compile.ts", "processor/lineage.ts", "processor/processor.ts", "processor/resolver.ts"].map(read).join("\n")

  assert.doesNotMatch(block, /class ModelOutput|static watchdog/)
  assert.match(completion, /class CompletionView/)
  assert.match(completion, /value\.calls \?\? \(this\.value\.call/)
  assert.match(architecture, /partial function `sigma : Address ⇀ \(Block \| Blob\)`/)
  assert.match(architecture, /fork is two Block appends from one ancestor/)
  assert.match(architecture, /Processor is one reentrant execution system over Memory/)
  assert.match(memory, /append\(draft: BlockDraft\)/)
  assert.match(memory, /get\(address: Address\)/)
  assert.match(memory, /type Entry = Block \| Blob/)
  assert.doesNotMatch(memory, /RecordEntry|LeafEntry/)
  assert.match(graph, /closure\(roots: Iterable<Address>\)/)
  assert.match(graph, /difference\(heads: Iterable<Address>, bases: Iterable<Address>\)/)
  assert.match(bundle, /static export\(memory: Memory, roots: readonly Address\[\]\)/)
  assert.match(bundle, /import\(memory: Memory\): readonly Address\[\]/)
  assert.doesNotMatch(bundle, /static capture\(|install\(memory:/)
  assert.doesNotMatch(processor, /Address\.derive|BlockCodec|ByteStorage|#memory\.(?:appendBlob|getBlob|inspect|contains)\(/)
})

test("processor derives every structural fact through one graph algebra", () => {
  const architecture = read("ARCHITECTURE.md")
  const processor = read("processor/processor.ts")
  const compiler = read("processor/compile.ts")
  const lineage = read("processor/lineage.ts")

  assert.match(architecture, /derives one `Graph` from its supplied `Memory` and shares that same\s+algebra/)
  assert.match(architecture, /`Lineage` is the sole\s+owner of the ordered primary-parent walk/)
  assert.equal(processor.match(/new Graph\(/g)?.length, 1)
  assert.doesNotMatch(compiler + lineage, /new Graph\(/)
  assert.match(processor, /#graph\.tips\(values\)/)
  assert.match(lineage, /#graph\.difference\(/)
  assert.match(lineage, /graph\.parents\(block\.address\)\[0\]/)
  assert.doesNotMatch(processor + compiler, /\.closure\(|\.reachable\(|\.difference\(|\.meet\(/)
  assert.doesNotMatch(processor, /\.parents\[[^\]]+\]/)
})

test("loop solely owns settlement while dispatcher consumes derived frame state", () => {
  const architecture = read("ARCHITECTURE.md")
  const processor = read("processor/processor.ts")
  const dispatcher = read("processor/dispatch.ts")

  assert.match(architecture, /`Loop` schedules primary and forked spaces through that transition/)
  assert.match(architecture, /Only Loop invokes fork,\s+slot service, landing, and watchdog transitions/)
  assert.match(architecture, /never public `join` or `exhaust` operations/)
  assert.doesNotMatch(processor, /^  (?:join|exhaust)\(/m)
  assert.match(processor, /#landAt\(/)
  assert.match(processor, /#openAt\(/)
  assert.match(processor, /#exhaustAt\(/)
  assert.match(dispatcher, /registers\.frame\?\.equals\(registers\.head\)/)
  assert.doesNotMatch(dispatcher, /decoded\?\.calls\.length === 1/)
})

test("instruction definitions describe mechanism while the root system owns routine policy", () => {
  const architecture = read("ARCHITECTURE.md")
  const definitions = INSTRUCTIONS.map((instruction) => instruction.description).join("\n")
  const system = read("seed/system.md")

  assert.doesNotMatch(definitions, /task names|named routine|research\.md|plan\.md/i)
  assert.match(architecture, /Choosing open or closed composition is root-system policy, never Processor\s+instruction semantics/)
  assert.match(system, /Select a\s+matching routine by the task's semantics/)
  assert.match(system, /operator need not write its\s+filename/)
})

test("namespace presentation exposes structure without naming consumers", () => {
  const architecture = read("ARCHITECTURE.md")
  const compiler = read("processor/compile.ts")

  assert.match(architecture, /namespace projection states only each value's structural kind\s+or declared media type and size/i)
  assert.match(architecture, /never lists consumers such as an\s+instruction or outside Tool/)
  assert.match(architecture, /does not decide which system matches an operator's\s+meaning/)
  assert.match(compiler, /namespace entries/)
  assert.doesNotMatch(compiler, /call · command|operations =/)
})

test("diagnostics are one observational path across interrupt boundaries", () => {
  const architecture = read("ARCHITECTURE.md")
  assert.match(architecture, /supplies one `LogPort`/)
  assert.match(architecture, /named channels are projections over its one threshold\s+table and one sink/)
  assert.match(architecture, /interrupt road\s+is observable at its HTTP receipt, World lease revocation, Processor\s+cycle\/tool fence, logical drain, and HTTP answer/)
  assert.match(architecture, /World and Processor transitions also carry the World-local run\s+number/)
  assert.match(architecture, /diagnostics write failure\s+cannot stop or alter the machine/)
})

test("teachings never offer an address-shaped placeholder as an operand", () => {
  const teachings = ["seed/system.md", "seed/compact.md", "seed/research.md", "seed/computer.md", "seed/mcp-stdio.md", "seed/terminal-work.md", "seed/plan.md", "seed/survey.md"].map(read).join("\n")
  assert.doesNotMatch(teachings, /#(?:…|<|[0-9a-f]{0,11}…)/)
})

test("named routines have explicit open and closed composition forms", () => {
  const system = read("seed/system.md")
  const routines = [read("seed/computer.md"), read("seed/mcp-stdio.md"), read("seed/research.md"), read("seed/terminal-work.md"), read("seed/plan.md"), read("seed/survey.md")]

  assert.match(system, /open composition uses `load`/)
  assert.match(system, /closed composition uses `call`/)
  assert.match(system, /Loading is not a lesser or failed form/)
  assert.match(system, /Only `call` grants the\s+routine system authority/)
  assert.match(system, /subproblem\s+has a complete argument, a finite acceptance condition, and one returned value\s+that is sufficient for every caller dependency/)
  assert.match(system, /closed call isolates language context, not outside mutable\s+effects/)
  assert.match(system, /Do not wrap the whole current task merely to activate guidance/)
  assert.match(system, /Loaded text is inert evidence and executes nothing/)
  for (const routine of routines) {
    assert.match(routine, /When this Block is\s+loaded/)
    assert.match(routine, /selected as the\s+system of a\s+closed call/)
    assert.doesNotMatch(routine, /activation has already happened/)
  }
  const architecture = read("ARCHITECTURE.md")
  assert.match(architecture, /Namespace routines are inert Blocks with two valid compositions/)
  assert.match(architecture, /Loading does not grant system authority/)
  assert.match(architecture, /closed composition is a lawful dependency boundary when its\s+argument is complete and its final value is sufficient for every caller\s+dependency/)
})

test("a base cut requires one graph-closed sufficient continuation", () => {
  const system = read("seed/system.md")
  const architecture = read("ARCHITECTURE.md")

  assert.match(system, /continuation can be derived from the checkpoint's\s+closure and future observations without reading the discarded prefix/)
  assert.match(system, /If no\s+such value stands, do not move/)
  assert.match(system, /objective, every accepted result, the standing\s+candidate, unresolved conditions, and the evidence needed to choose the next\s+operation/)
  assert.match(architecture, /cut is lawful exactly when future\s+transitions can be derived from that closure and future observations without\s+reading the discarded lineage prefix/)
})

test("parallel closed calls are a replayable fork and ordered join", () => {
  const architecture = read("ARCHITECTURE.md")
  const machine = read("machine.ts")
  const processor = read("processor/processor.ts")
  const loop = read("processor/loop.ts")
  const dispatch = read("processor/dispatch.ts")
  const walls = read("scripts/arch-check.ts")
  const system = read("seed/system.md")
  assert.match(architecture, /closed\s+`call` is the same derived fork operation at every cardinality/)
  assert.match(architecture, /drives those frame heads concurrently on the processor lifetime/)
  assert.match(architecture, /lands each returned value onto the parent line as it arrives/)
  assert.match(architecture, /replays\s+without\s+a\s+hidden\s+continuation\s+table/)
  assert.match(architecture, /Forked model passes therefore run with that\s+watch disabled/)
  assert.match(architecture, /closure of the durable head plus Processor's live fork heads/)
  assert.match(architecture, /observation set is an\s+aperture over Blocks that already stand, never continuation authority/)
  assert.match(architecture, /Removing that aperture cannot alter execution or the eventual join/)
  assert.match(architecture, /Processor owns the selected primary head through one `HeadPort`/)
  assert.match(architecture, /port is\s+the persistence boundary of that register, not a second owner/)
  assert.match(architecture, /Supersession is cancellation,\s+not a Processor fault, and cannot append a trap to the newer head/)
  assert.match(processor, /async #stepAt\(head: Address, options: StepOptions/)
  assert.doesNotMatch(processor, /new Processor\s*\(/)
  assert.doesNotMatch(processor, /type Fork/)
  assert.match(loop, /readonly #frames = new Map<string, FrameObservation>/)
  assert.match(loop, /#slot\(request/)
  assert.match(processor, /#landAt\(request/)
  assert.match(dispatch, /class Dispatcher/)
  assert.match(dispatch, /externals\(output: Block, decoded: DispatchDecoded/)
  assert.doesNotMatch(dispatch, /enter\(output|semantics\.enter/)
  assert.match(processor, /Only a processor-minted FORK marker opens a frame/)
  assert.doesNotMatch(machine, /#(?:settle|frame|commit|frames|runningHead)|Promise\.all\(requests/)
  assert.equal(machine.match(/new Processor\s*\(/g)?.length, 1)
  assert.match(walls, /EXECUTION OWNERSHIP/)
  assert.match(walls, /Processor must own exactly one selected HeadPort/)
  assert.match(walls, /Machine must compose at least one Processor/)
  assert.match(walls, /every declared Processor must be assembled exactly once/)
  assert.match(walls, /World\.identity must project Machine\.machineId/)
  assert.match(system, /independent outside tools and closed calls together; they run concurrently/)
})

test("the root system is the sole machine teaching", () => {
  assert.equal(existsSync(join(root, "seed", "machine.md")), false)
  assert.ok(read("seed/system.md").length < 14_000)
})

test("the architecture source set excludes the mutable computer workspace", () => {
  const walls = read("scripts/arch-check.ts")
  const architecture = read("ARCHITECTURE.md")
  const runtime = read("composition/runtime.ts")
  const host = read("adapters/host-computer.ts")

  assert.match(walls, /SKIP_DIRS = new Set\(\[[^\]]*"workspace"/)
  assert.match(walls, /COMPUTER ROOT/)
  assert.match(walls, /Computer root must be BERRY_WORKSPACE/)
  assert.match(architecture, /one working filesystem root: `BERRY_WORKSPACE` when set, otherwise the\s+machine directory's `workspace` \(normally `\.berry\/workspace`\)/)
  assert.match(architecture, /Composition\s+alone selects that root/)
  assert.match(architecture, /Inside the isolated Computer that root has the\s+stable name `\/workspace`/)
  assert.match(architecture, /no value renames the synthetic side of that\s+one projection/)
  assert.match(architecture, /host and synthetic root are\s+read-only outside the workspace/)
  assert.match(architecture, /`\/tmp` is a projection of the workspace's `\.tmp`/)
  assert.match(architecture, /unsafe test harness\s+may delegate that outer boundary to its enclosing container, but it does not\s+redirect the working root/)
  assert.match(runtime, /const workspace = resolve\(this\.environment\.get\("BERRY_WORKSPACE"\) \?\? join\(directory, "workspace"\)\)/)
  assert.match(runtime, /temporary: join\(workspace, "\.tmp"\)/)
  assert.match(runtime, /TMPDIR: join\(workspace, "\.tmp"\)/)
  assert.match(host, /const SANDBOX_WORKSPACE = "\/workspace"/)
  assert.match(host, /"--bind", this\.#root, SANDBOX_WORKSPACE/)
  assert.match(host, /"--remount-ro", "\/"/)
  assert.match(host, /"--chdir", projectedCwd/)
  assert.match(host, /if \(!this\.#done\) this\.#signal\("SIGKILL"\)/)
  assert.match(host, /timer\.unref\(\)/)
})

test("computer and MCP teachings preserve the external-device boundary", () => {
  const architecture = read("ARCHITECTURE.md")
  const computer = read("seed/computer.md")
  const mcp = read("seed/mcp-stdio.md")

  assert.match(architecture, /`Computer` is the external port `spawn -> Process`/)
  assert.match(architecture, /remaining process\s+event enters World as the ordinary `input` Block/)
  assert.match(architecture, /spawn does not\s+publish output until its acknowledgement is committed/)
  assert.match(architecture, /event class under a finite wall/)
  assert.match(architecture, /physical terminal occurs first,\s+that same prefix and terminal become an unsuccessful spawn result/)
  assert.match(architecture, /one physical event has one computational\s+receipt and cannot race its own spawn acknowledgement/)
  assert.match(architecture, /One physical terminal has one computational receipt/)
  assert.match(architecture, /closed stdin refuses only\s+the pending write or close operation/)
  assert.match(architecture, /host stream error is consumed at the\s+adapter boundary/)
  assert.match(architecture, /`run\.command` is exactly one explicit visible Block address/)
  assert.match(architecture, /`args` belongs only to `run`/)
  assert.match(read("adapters/host-computer.ts"), /child\.stdin\.on\("error", \(error\) => this\.#failStdin\(error\)\)/)
  assert.match(architecture, /terminal caused by the\s+`stop` Tool is consumed by its committed result/)
  assert.match(architecture, /abandonment releases the process event/)
  assert.match(architecture, /observation failure cannot strand or revive\s+the session/)
  assert.match(computer, /outside device reached through its execution and\s+file tools/)
  assert.match(computer, /Use `bash` for one bounded Bash operation/)
  assert.match(computer, /Use `run` when executing an addressed immutable program/)
  assert.match(computer, /must outlive one call starts with `spawn`/)
  assert.match(computer, /observation is needed before the next operation, select\s+`waitFor: "event"`, `"stdout"`, `"stderr"`, or `"exit"`/)
  assert.match(computer, /mechanism does not call arbitrary output\s+ready/)
  assert.match(computer, /unsuccessful spawn result still carries\s+its observed prefix and terminal/)
  assert.match(computer, /committed `stop`\s+result is already its terminal receipt/)
  assert.match(computer, /declare its\s+`stdoutMediaType`; this creates one typed payload without guessing/)
  assert.match(mcp, /protocol implemented by programs over the attached computer/)
  assert.match(mcp, /`mcp-gateway`\s+program owns one server subprocess and its stdio/)
  assert.match(mcp, /Separate client calls are lawful because\s+the one gateway/)
  assert.match(mcp, /mcp_dispatch_unanswered.*indeterminate/)
  assert.match(mcp, /never make\s+a continuing session depend on a moving `latest` selector/)
  assert.match(mcp, /documented installer belonging to that exact\s+server package and version/)
  assert.match(mcp, /event carried in that result is\s+the gateway's `ready` stdout event/)
  assert.match(mcp, /gateway alone owns its socket/)
  assert.match(mcp, /first commit `stop`, then start the replacement in a\s+later completion/)
  assert.match(mcp, /client reads requests only from stdin/)
  assert.doesNotMatch(mcp, /Markdown image|attached in chat|Glass/)
  assert.match(architecture, /Empty or malformed input is a public input refusal/)
  assert.match(architecture, /Cleanup and replacement launch are ordered\s+transitions, never parallel slots/)
  assert.match(mcp, /`load` does not read host paths/)
  assert.match(mcp, /A\s+text path is not a media deliverable/)
})

test("a returned path is a typed designation, never a mutable filename door", () => {
  const architecture = read("ARCHITECTURE.md")
  const resolver = read("processor/resolver.ts")
  const files = read("world/files.ts")
  const computer = read("world/computer-tools.ts")
  const glass = read("clients/app/src/feed.ts")

  assert.match(architecture, /ordered\s+`bindings` declaration/)
  assert.match(architecture, /following\s+`block` parts contain the values in the same order/)
  assert.match(architecture, /Markdown link target is an address use/)
  assert.match(architecture, /HTTP still reads bytes only by\s+descriptor through `\/blob`/)
  assert.match(architecture, /never reopens the mutable workspace by path/)
  assert.match(architecture, /Markdown image is the sole in-prose media placement operator/)
  assert.match(architecture, /default presentation of successful outside results/)
  assert.match(architecture, /explicit placement\s+owns it and suppresses the default evidence tile/)
  assert.match(architecture, /value is drawn at most once in one feed projection/)
  assert.match(architecture, /Reachability authorizes\s+the target; syntax determines its presentation/)
  assert.match(architecture, /follows result shells only while each carries\s+exactly one typed value/)
  assert.match(architecture, /plural result cannot inhabit one media position/i)
  assert.match(resolver, /static bindings\(content: Content\)/)
  assert.match(resolver, /MARKDOWN_TARGET/)
  assert.match(resolver, /const relative = `\.\/\$\{designation\}`/)
  assert.match(files, /bindings: \[path\]/)
  // one binding spelling per tool return; write_file's two forms share one return
  assert.equal((files.match(/bindings: \[path\]/g) ?? []).length, 5)
  assert.match(computer, /kind: "files", bindings:/)
  assert.match(glass, /named !== undefined && typedTargets\.includes\(named\)/)
  assert.match(glass, /resultBindings\(body\.content\)/)
  assert.match(glass, /explicitlyPlaced\.has\(value\)/)
})

test("run is addressed execution while Bash remains one session projection", () => {
  const computer = read("world/computer-tools.ts")
  const computerPort = read("world/computer.ts")
  const port = read("processor/port.ts")
  const resolver = read("processor/resolver.ts")
  const dispatch = read("processor/dispatch.ts")

  assert.doesNotMatch(computer, /LAUNCH_CHOICE|args\["program"\]|program: \{ type: "string" \}/)
  assert.equal((computer.match(/required: \["command"\]/g) ?? []).length, 3)
  assert.match(computer, /invocation\?\.references\.get\(command\)/)
  assert.match(computer, /name: "run"/)
  assert.match(computer, /run\.command must be one explicit visible Block address/)
  assert.doesNotMatch(computer, /name: "computer"/)
  assert.doesNotMatch(computerPort, /ToolDefinition|implements Tool|ComputerSessions|Memory|FileGraph/)
  assert.doesNotMatch(computer, /BoundedComputerTool|#language/)
  assert.match(computer, /class RunTool implements Tool/)
  assert.match(computer, /class BashTool implements Tool/)
  assert.match(computer, /class OutputProjection/)
  assert.match(computer, /new BashTool\(options, spawn\)/)
  assert.match(read("adapters/host-computer.ts"), /\["\/bin\/bash", "-o", "pipefail", "-lc", launch\.command\]/)
  assert.match(read("world/process.ts"), /kind: "bash"; command: string/)
  assert.match(read("ARCHITECTURE.md"), /`bash` fixes the command language to Bash with `pipefail` and closes stdin/)
  assert.match(read("ARCHITECTURE.md"), /A pipeline therefore\s+retains the rightmost failing stage as its terminal status/)
  assert.match(read("ARCHITECTURE.md"), /`RunTool` and `BashTool` are independent objects, not empty subclasses/)
  assert.match(port, /references: ReadonlyMap<string, Address>/)
  assert.doesNotMatch(port, /addresses: ReadonlyMap/)
  assert.match(resolver, /argumentReferences\(value: Json\)/)
  assert.match(dispatch, /decoded\.addresses\.argumentReferences\(call\.args\)/)
  // an outside operand asks for the transported value; the closed call
  // keeps verbatim references for the frame to authenticate
  assert.match(dispatch, /this\.#semantics\.transported\(address\)/)
})

test("World depends on Processor only through its inert port contract", () => {
  const architecture = read("ARCHITECTURE.md")
  const port = read("processor/port.ts")

  assert.match(architecture, /`processor\/port\.ts` is Processor's sole outside Tool and head contract/)
  assert.match(architecture, /World may type-import that\s+contract and no other Processor module/)
  assert.doesNotMatch(port, /ContextCompiler|Resolver|Dispatcher|class /)
})

test("the root system derives semantic progress and forks measurable candidates", () => {
  const system = read("seed/system.md")
  const architecture = read("ARCHITECTURE.md")

  assert.match(system, /derives a finite obligation set from the\s+request's meaning/i)
  assert.match(system, /each obligation with its own acceptance condition/)
  assert.match(system, /Start\s+independent ready obligations in the same completion/)
  assert.match(system, /a fork, not a deliberation/)
  assert.match(system, /concurrent closed calls in one completion/)
  assert.match(system, /keep the measured winner/)
  assert.match(system, /idiomatic instruction gestures, task-agnostic/)
  assert.match(system, /a\s+store result — a metavariable, never sent literally/)
  assert.match(system, /set_base \{ "address": C \}/)
  assert.match(system, /"tree": \["note\.first", "note\.second"\]/)
  assert.match(system, /Candidate one: <complete brief>/)
  assert.match(architecture, /Planning, wherever taught, states semantic progress, not another execution\s+format/)
  assert.match(architecture, /Planning composes the existing language mechanisms instead of absorbing them/)
  assert.match(architecture, /planning teaching\s+may give a concrete instruction sequence and a task-shaped index convention/)
  assert.match(architecture, /No routine introduces scheduler state, a privileged work record, or\s+another transition mechanism/)
})

test("the root system derives finite convergence without prescribing a capability", () => {
  const system = read("seed/system.md")
  const architecture = read("ARCHITECTURE.md")

  assert.match(system, /Derive the\s+acceptance relation before exploring solutions/i)
  assert.match(system, /Maintain one standing\s+complete candidate/)
  assert.match(system, /smallest complete candidate before pursuing\s+refinements/)
  assert.match(system, /keep it materialized at the requested destination/)
  assert.match(system, /Convert a rejection into a concrete unsatisfied condition/)
  assert.match(system, /smallest change causally derived from that condition/)
  assert.match(system, /Never\s+repeat the same candidate under the same observation/)
  assert.match(system, /retain the last complete candidate/)
  assert.match(system, /Finish only when the standing\s+candidate satisfies the original acceptance relation/)
  assert.match(system, /mutable external files or processes require `computer\.md`/)
  assert.match(system, /Applicable teachings compose; selecting one never excludes another/)
  assert.match(architecture, /Verified work states convergence as an acceptance relation over one\s+standing complete candidate/)
  assert.match(architecture, /Both disciplines live in the root system teaching/)
})

test("research acquisition has a terminal instead of an unquenchable one-more loop", () => {
  const research = read("seed/research.md")

  assert.match(research, /one search bundle, one fetch\s+bundle, and at most one repair bundle/)
  assert.match(research, /at most three\s+tool-bearing turns/)
  assert.match(research, /never announce\s+"one more search" and reopen acquisition/)
  assert.match(research, /A call-free turn ends the\s+current work immediately and\s+irreversibly/)
  assert.match(research, /never end with a\s+transition/)
})

test("derived indexes cannot enter the Merkle memory waist", () => {
  const architecture = read("ARCHITECTURE.md")
  const walls = read("scripts/arch-check.ts")

  assert.match(architecture, /Finding by meaning is a projection over Memory, never a Memory operation/)
  assert.match(architecture, /covered only after all of its parents are covered/)
  assert.match(architecture, /query returns canonical Addresses plus explicitly non-authoritative scores/)
  assert.match(walls, /indexer may reach only the sealed server\/wire\.ts contract/)
})

test("a child returns its deliverable as the final block without an address handshake", () => {
  const architecture = read("ARCHITECTURE.md")
  const research = read("seed/research.md")
  const system = read("seed/system.md")

  assert.match(architecture, /final child block is the return value itself/)
  assert.match(architecture, /collapsed Glass projection folds a child's intermediate stretch behind\s+the call handle but projects the exact final block carried by the caller's\s+result/)
  assert.match(architecture, /neither hides the returned value nor\s+chooses an artifact by interpreting prose/)
  assert.match(system, /return it as the\s+complete requested deliverable, never a plan or a progress report/)
  assert.match(research, /Return the complete report as this work's final words/)
  assert.match(research, /In a closed call, this final Block is already the durable typed\s+value delivered to the caller/)
  assert.match(research, /do not ask\s+the caller to recover an address from prose/)
  assert.match(system, /returned value already is the operator's complete requested\s+deliverable, do not reproduce it/)
  assert.match(system, /one brief handoff sentence—no recap, evidence list, or\s+regenerated copy/)
  assert.doesNotMatch(research, /full report:|Deliver by reference/)
})

test("the media teaching puts the model's own modality before blind pipelines", () => {
  const media = read("seed/media.md")
  assert.match(media, /Reading an image file makes it visible/)
  assert.match(media, /never re-derived through a blind pipeline/)
  assert.match(media, /conclusion of every look/)
  assert.match(media, /Visual acceptance is proven by a look/)
  assert.match(read("seed/system.md"), /media a model modality reads[\s\S]*requires `media\.md`/)
})
