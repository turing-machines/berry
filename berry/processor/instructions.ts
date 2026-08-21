import type { Hash, Json } from "../tape/hash.ts"
import { isJsonRecord, parseAddress } from "../tape/hash.ts"
import type { Content, Draft, Name, Provenance } from "../tape/block.ts"
import { contentOfBody, draftOf, idOf, manifestOf, resultOf } from "../tape/block.ts"
import type { BlockReader } from "../tape/closure.ts"
import type { Registers } from "./registers.ts"
import { isControlRegister } from "./registers.ts"

/**
 * The trap table (§4, §11): the machine instructions the processor decodes. The model issues a
 * service REQUEST (§4); the table holds the HANDLER that services it — the
 * OS canon's trap handler, a one-shot function, never a daemon. A handler
 * is handed READ access only and returns content, drafts and register
 * writes — the step appends and applies (§10.5: a trap does not write).
 */

/** A tool's definition: the model-facing declaration the table projects —
 * the name, the diagnostic, the schema. Declared beside the Handler because
 * a tool IS the pair (definition, handler); dialects consume it, never define it. */
export type ToolDefinition = Readonly<{ name: string; description: string; parameters: unknown }>

export type HandlerContext = Readonly<{
  read: BlockReader
  registers: Registers
  args: Json
  /** The trap frame's return address: the trap output's own tape address —
   * already on the tape before the handler runs, exactly as a classical
   * SVC handler holds where it was entered. A monitor service saves
   * "where the caller stopped" from here; most handlers never look. */
  call: Hash
  /** The turn's lifetime: the operator's cut reaches a RUNNING handler
   * through here (a live 120s run once held the machine mute and
   * uncuttable while the operator shouted) — a long tool call races it
   * beside its own clocks; instant handlers never look. */
  signal?: AbortSignal
}>

/** A register write the step applies: a reserved name configures, any
 * other name binds; null unbinds; `tools` carries the mask. */
export type RegisterWrite = Readonly<{ name: string; block: Hash | null; tools?: readonly Name[] }>

export type HandlerOutcome = Readonly<{
  content: Content
  appends?: readonly Draft[]
  writes?: readonly RegisterWrite[]
}>

/** A handler may reach the world (§4: the privileged layer executes by
 * the table) — so it may be asynchronous; it still only READS the machine
 * and returns content, drafts and writes. */
export type Handler = (ctx: HandlerContext) => HandlerOutcome | Promise<HandlerOutcome>

/** The one fault envelope: `fault` names the violated law; the rest states
 * the fix at the point of failure — one flat shape everywhere;
 * monitor services write theirs through here too. */
export const failure = (fault: string, detail: { readonly [key: string]: Json }): HandlerOutcome => ({
  content: [{ kind: "json", value: { fault, ...detail } }],
})

/** A host error's own words for a diagnostic, stated once: the message
 * alone — never a stack, never a class name — the diagnostic bounds it. */
export const messageOf = (error: unknown): string => String(error instanceof Error ? error.message : error)

/** The close pair's one content — the operator's port act speaks it;
 * the model's table holds no close. */
const CLOSED: Content = [{ kind: "json", value: { closed: true } }]

/** The one composer of a close (§3, §4, §8): the trace-ending trap and its
 * pair commit as one atomic act, whoever asked — a closed machine with an
 * unanswered call is unrepresentable. The output's address is assigned from
 * its content (an address is a function of content), so the pair names its
 * call with no second phase. */
export const closeDrafts = (tip: Hash | undefined, provenance: Provenance): readonly [Draft, Draft] => {
  const output = draftOf(
    { kind: "output", completion: { stop: "trap", content: [], call: { tool: "close", args: {} } } },
    provenance,
    ...(tip === undefined ? [] : [tip]),
  )
  return [output, resultOf(idOf(output), CLOSED)]
}

/** The tolerant read of a call's args, stated once: a json record
 * passes whole, anything else reads empty — each service's own checks
 * state from there. Monitor services read theirs through here too. */
export const argsOf = (args: Json): { readonly [key: string]: Json } => (isJsonRecord(args) ? args : {})

/** The tolerant read of a tool call's ONE string operand, stated once: a
 * bare string IS the operand, otherwise the named key of the record; an
 * empty notation is a missing one — the tool call's own refusal states. */
export const operandOf = (args: Json, key: string): string | undefined => {
  const held = typeof args === "string" ? args : argsOf(args)[key]
  return typeof held === "string" && held !== "" ? held : undefined
}

/** The addressing law's refusal, stated once for bind and load — with
 * the absolute-path diagnostic bought by a live incident: a model wrote
 * /home/…/workspace/shot.png, read name_unknown, and concluded the file
 * was unreachable, when disk/workspace/shot.png stood one walk away. */
const nameUnknown = (value: string, expected: string): HandlerOutcome =>
  failure("name_unknown", {
    observed: value.slice(0, 80),
    expected,
    ...(value.startsWith("/")
      ? { hint: "an absolute filesystem path never resolves — a path walks from a BOUND NAME at its first segment (see your registers region), e.g. disk/workspace/…" }
      : {}),
  })

/** The addressing law (§2.1/§5), stated once: a written address pins; a
 * name resolves in the registers; a path (`disk/system.md`) resolves its
 * first segment there and walks tree manifests — late at the root, pinned
 * below. The exact bound word always wins over a walk. Termination is
 * by construction: manifest values address earlier records, so a walk can
 * only descend into the past. */
/** One namespace, read side: the control registers answer resolution beside
 * the bindings — memory-mapped, PDP-11 style, no special tool call. `tools`
 * is the PSW mask, not an address — it never resolves. */
const registerOf = (registers: Registers, name: string): Hash | undefined =>
  isControlRegister(name) ? registers[name] : registers.bindings.get(name)

export const resolve = (read: BlockReader, registers: Registers, value: string): Hash | undefined => {
  const pinned = parseAddress(value)
  if (pinned !== undefined) return pinned
  const exact = registerOf(registers, value)
  if (exact !== undefined) return exact
  if (!value.includes("/")) return undefined
  const [root, ...restRaw] = value.split("/")
  const rest = restRaw.filter((held) => held !== "")
  if (root === undefined || rest.length === 0) return undefined
  let cursor = registerOf(registers, root)
  for (const segment of rest) {
    if (cursor === undefined) return undefined
    const block = read(cursor)
    if (block === undefined) return undefined
    cursor = manifestOf(block.body)?.[segment] as Hash | undefined
  }
  return cursor
}

/** The attenuation law (§7), stated once: a mask is instruction names,
 * never loses `bind` (lockout is unrepresentable), and can only narrow a
 * current mask. */
const narrowMask = (value: Json, current: readonly Name[] | undefined): Readonly<{ mask?: readonly Name[]; refused?: HandlerOutcome }> => {
  if (!Array.isArray(value) || value.some((held) => typeof held !== "string")) {
    return { refused: failure("tools_mask_invalid", { expected: "tools: an array of instruction names" }) }
  }
  const names = value as Name[]
  if (!names.includes("bind")) {
    return {
      refused: failure("attenuation_monotone", {
        expected: "the mask may never remove bind — the machine can always move its own bindings",
      }),
    }
  }
  if (current !== undefined) {
    const wide = new Set(current)
    const escapees = names.filter((held) => !wide.has(held))
    if (escapees.length > 0) {
      return { refused: failure("attenuation_monotone", { observed: escapees, expected: "the mask can only narrow" }) }
    }
  }
  return { mask: names }
}

/** bind: write a register — a name to a block address; null unbinds. The
 * step applies the write; the recorded result states it. Narrowing `tools`
 * may never remove `bind` itself: self-lockout is unrepresentable (§7). */
const bind: Handler = ({ read, registers, args }) => {
  const input = argsOf(args)
  const name = input["name"]
  if (typeof name !== "string" || name === "") {
    return failure("bind_name_invalid", { expected: "name: the name to bind", observed: typeof name })
  }
  // the mask is not an address: it has its own instruction with its own
  // law — one write word covers ONE blob store (control registers and names), never two laws
  if (name === "tools") {
    return failure("mask_not_bindable", { hint: 'the mask is not an address — narrow it with its own instruction: mask { tools: ["…"] }' })
  }
  const value = input["value"]
  if (value === null) {
    return { content: [{ kind: "json", value: { name, block: null } }], writes: [{ name, block: null }] }
  }
  if (typeof value !== "string") {
    return failure("bind_value_invalid", { expected: "value: a sha256:… address, or null to unbind", observed: typeof value })
  }
  const bound = resolve(read, registers, value)
  if (bound === undefined) {
    return nameUnknown(value, "a sha256:… address, a bound name, or a path through a tree (disk/system.md)")
  }
  const held = read(bound)
  if (held === undefined) {
    return failure("block_unknown", { observed: bound })
  }
  // the one register-specific write rule so far: the visibility cursor names a
  // CHAIN block — the window walk ends where it stands, and a data block
  // never meets the walk (the silent-unbounded-window class states
  // instead). The day control registers accrete more such rules, the write word
  // splits by the mask's own criterion; one rule is a rule, not a word.
  if (name === "after" && held.body.kind !== "output" && held.body.kind !== "result") {
    return failure("after_not_on_chain", {
      observed: held.body.kind,
      hint: "after is the visibility cursor: it names a block of the chain (an output or a result); a data block never meets the window walk",
    })
  }
  // the typed block part makes the bound block a parent of the recorded result:
  // the referential closure law carries the bound block into every closure by itself
  return {
    content: [{ kind: "json", value: { name, block: bound as string } }, { kind: "block", block: bound }],
    writes: [{ name, block: bound }],
  }
}

/** mask: narrow the PSW — the one monotone write (S/360 STNSM's road:
 * store-then-AND). The operand is a set of instruction names, never an
 * address — which is why the mask is its own instruction and not a bind.
 * It only ever narrows, and it never loses `bind` (§7): lockout is
 * unrepresentable; the wider mask lives with the caller. */
const mask: Handler = ({ registers, args }) => {
  const input = argsOf(args)
  const narrowed = narrowMask(input["tools"] ?? null, registers.tools)
  if (narrowed.refused !== undefined) return narrowed.refused
  return {
    content: [{ kind: "json", value: { tools: narrowed.mask as string[] } }],
    writes: [{ name: "tools", block: null, tools: narrowed.mask as readonly Name[] }],
  }
}

/** load: read a name's block into context. Applies nothing, restores nothing. */
const load: Handler = ({ read, registers, args }) => {
  const input = argsOf(args)
  const name = input["name"]
  if (typeof name !== "string") return failure("load_name_invalid", { expected: "name: a bound name or a sha256:… address" })
  if (name === "tools") {
    return failure("register_not_a_block", {
      hint: "tools is the PSW mask — a list of instruction names, standing in your registers region; it has no address to load",
    })
  }
  const target = resolve(read, registers, name)
  if (target === undefined) {
    if (isControlRegister(name)) {
      return failure("register_unset", { register: name, hint: `this control register holds no address; bind ${name} sets it` })
    }
    return nameUnknown(name, "a bound name, a sha256:… address, a register (system), or a path through a tree (disk/system.md)")
  }
  const block = read(target)
  if (block === undefined) return failure("block_unknown", { observed: target })
  if (block.body.kind === "bytes") {
    // the payload lives on the blob store; the descriptor rides the result as
    // a typed part, so the closure — and the client — carry the file
    // itself (a live model base64'd a PNG into prose for want of this
    // road, then gave up on showing it at all)
    return {
      content: [
        { kind: "json", value: { loaded: target as string, kind: "bytes", mediaType: block.body.mediaType, size: block.body.size } },
        { kind: "block", block: target },
      ],
    }
  }
  return { content: [{ kind: "json", value: { loaded: target as string, kind: block.body.kind } }, ...contentOfBody(block.body)] }
}

/** The wire projection of the machine instructions — the diagnostics live
 * BESIDE the table they project (the control law: a dialect consumes the
 * declaration, never defines it). One entry per trap table row — a drift
 * between the two tables is pinned by a test. */
export const INSTRUCTION_TOOL: Readonly<{ [tool: string]: Readonly<{ description: string; parameters: Json }> }> = {
  bind: {
    description:
      "Bind a name to a block address; value null unbinds. One write word for the whole volatile blob store: a reserved name (system/model/after) configures the machine, any other name enters your translation table — a name follows re-bind, a sha256:… address pins forever. The recorded result IS the effect.",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "the name to bind" },
        value: { type: ["string", "null"], description: "a sha256:… address or a bound name; null unbinds" },
      },
      required: ["name"],
    },
  },
  mask: {
    description:
      "Narrow your instruction mask — the one monotone write: the mask only ever narrows, never widens, never clears, and never loses bind. The wider mask lives with your caller; a masked tool does not exist for this context.",
    parameters: {
      type: "object",
      properties: {
        tools: { type: "array", items: { type: "string" }, description: "the full set of instruction names to KEEP — a subset of the current mask" },
      },
      required: ["tools"],
    },
  },
  load: {
    description:
      "Read a named or addressed block's content into this result. A path walks tree manifests: disk/system.md loads that leaf. Loading a bytes descriptor (a file, an image) pins the file into the trace — to SHOW it to the operator, write its sha256:… address in your prose after the load and it draws at that spot; never spill bytes into your words. A model that reads the medium SEES the bytes for the cycle that loaded them; afterwards only the address stands — load it again to look again. Applies nothing, restores nothing.",
    parameters: {
      type: "object",
      properties: { name: { type: "string", description: "a bound name, a register (system), a sha256:… address, or a path like disk/system.md" } },
      required: ["name"],
    },
  },
}

/** The model's table holds no close: a program EXITS (idling returns it to
 * its caller — the monitor's road) and never shuts the machine down —
 * LPSW was privileged for the same reason. Closing is the operator's
 * port act (§8); the terminal pair's composer (closeDrafts) stands
 * above, unchanged, because the §3 record law does not move. */
export const TRAP_TABLE: Readonly<{ [tool: string]: Handler }> = { bind, mask, load }
