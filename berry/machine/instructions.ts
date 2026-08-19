import type { Hash, Json } from "../tape/hash.ts"
import { readHashText } from "../tape/hash.ts"
import type { BootConfig, Content, Draft, HeadId, Name, Provenance } from "../tape/block.ts"
import { CONFIG_NAMES, CONFIG_PINS, contentOfBody, draftOf, idOf, manifestOf, pairOf, reservedHead } from "../tape/block.ts"
import type { BlockReader, HeadState } from "./fold.ts"

/**
 * The trap table (§4, §11): the machine's instructions. The model issues a
 * service REQUEST (§4); the table holds the HANDLER that services it — the
 * OS canon's trap handler, a one-shot function, never a daemon. A handler
 * is handed READ access only and returns content plus drafts — the step
 * appends (§10.5: a trap does not write). Effects are records: `bind` has
 * no side effect at all — the fold reads its recorded result; `boot` and
 * `send` return drafts the step lands.
 */

export type HandlerContext = Readonly<{
  read: BlockReader
  self: HeadId
  state: HeadState
  headOf: (head: HeadId) => HeadState | undefined
  args: Json
}>

export type HandlerOutcome = Readonly<{
  content: Content
  appends?: readonly Draft[]
  /** The monitor-wait (§6): defer the pairing — the trap stays lawfully
   * waiting, the head's edge freezes, and the debt program pairs this
   * very call with the callee's final when it closes. Distinguishable
   * from a crash by the graph alone: the callee's boot edge names it. */
  defer?: boolean
}>

/** A handler may reach the world (§4: the privileged layer executes by
 * the table) — so it may be asynchronous; it still only READS the machine
 * and returns content plus drafts. */
export type Handler = (ctx: HandlerContext) => HandlerOutcome | Promise<HandlerOutcome>

/** The one fault envelope: `fault` names the violated law; the rest teaches
 * the mending act at the point of failure — one flat shape everywhere. */
const failure = (fault: string, detail: { readonly [key: string]: Json }): HandlerOutcome => ({
  content: [{ kind: "json", value: { fault, ...detail } }],
})

/** The one composer of a close (§3, §4, §8): the trace-ending trap and its
 * pair land as one atomic act, whoever asked — a closed head with an
 * unanswered call is unrepresentable. The output's address is minted from
 * its content (an address is a function of content), so the pair names its
 * call with no second phase. */
export const closeDrafts = (head: HeadId, tip: Hash, provenance: Provenance): readonly [Draft, Draft] => {
  const output = draftOf(
    head,
    { kind: "output", completion: { stop: "trap", content: [], call: { tool: "close", args: { head: head as string } } } },
    provenance,
    tip,
  )
  return [output, pairOf(head, idOf(output), [{ kind: "json", value: { closed: head as string } }])]
}

const argsOf = (args: Json): { readonly [key: string]: Json } =>
  typeof args === "object" && args !== null && !Array.isArray(args) ? (args as { [key: string]: Json }) : {}

/** The addressing law (§2.1/§5), spelled once: a spelled address pins; a
 * name resolves in the caller's bindings; a path (`seed/system.md`)
 * resolves its first segment in the bindings and walks tree manifests —
 * late at the root, pinned below. The head's own exact word always wins
 * over a walk. Termination is by construction: manifest values address
 * earlier records, so a walk can only descend into the past. */
/** One standing namespace, read side: the pins are memory-mapped like the
 * write side already made them (bind system → X writes the register), so
 * a register name answers resolution beside the bindings — PDP-11 style,
 * no special gesture. `tools` is the PSW mask, not an address — it never
 * resolves. */
const standingOf = (state: HeadState, name: string): Hash | undefined =>
  (CONFIG_PINS as readonly string[]).includes(name)
    ? state.config[name as "system" | "model" | "after"]
    : state.bindings.get(name)

const resolve = (read: BlockReader, state: HeadState, value: string): Hash | undefined => {
  const pinned = readHashText(value)
  if (pinned !== undefined) return pinned
  const exact = standingOf(state, value)
  if (exact !== undefined) return exact
  if (!value.includes("/")) return undefined
  const [root, ...restRaw] = value.split("/")
  const rest = restRaw.filter((held) => held !== "")
  if (root === undefined || rest.length === 0) return undefined
  let cursor = standingOf(state, root)
  for (const segment of rest) {
    if (cursor === undefined) return undefined
    const block = read(cursor)
    if (block === undefined) return undefined
    cursor = manifestOf(block.body)?.[segment] as Hash | undefined
  }
  return cursor
}

/** The attenuation law (§7), spelled once: a mask is instruction names,
 * never loses `bind` (lockout is unrepresentable), and can only narrow a
 * standing mask — whoever spells it, bind or boot. */
const narrowMask = (value: Json, standing: readonly Name[] | undefined): Readonly<{ mask?: readonly Name[]; refused?: HandlerOutcome }> => {
  if (!Array.isArray(value) || value.some((held) => typeof held !== "string")) {
    return { refused: failure("tools_mask_invalid", { expected: "value: an array of instruction names" }) }
  }
  const names = value as Name[]
  if (!names.includes("bind")) {
    return {
      refused: failure("attenuation_monotone", {
        expected: "the mask may never remove bind — a head can always move its own bindings",
      }),
    }
  }
  if (standing !== undefined) {
    const wide = new Set(standing)
    const escapees = names.filter((held) => !wide.has(held))
    if (escapees.length > 0) {
      return { refused: failure("attenuation_monotone", { observed: escapees, expected: "the mask can only narrow" }) }
    }
  }
  return { mask: names }
}

/** bind: bind a name to a block; null unbinds. The recorded result IS the
 * effect — the fold reads it. Narrowing `tools` may never remove `bind`
 * itself: self-lockout is unrepresentable (§7). */
const bind: Handler = ({ read, state, args }) => {
  const input = argsOf(args)
  const name = input["name"]
  if (typeof name !== "string" || name === "") {
    return failure("bind_name_invalid", { expected: "name: the name to bind", observed: typeof name })
  }
  const value = input["value"]
  if (value === null) {
    if (name === "tools" && state.config.tools !== undefined) {
      return failure("attenuation_monotone", { expected: "a standing tools mask narrows; it is never cleared by its own head" })
    }
    return { content: [{ kind: "json", value: { name, block: null } }] }
  }
  if (name === "tools") {
    const narrowed = narrowMask(value ?? null, state.config.tools)
    if (narrowed.refused !== undefined) return narrowed.refused
    return { content: [{ kind: "json", value: { name, block: null, tools: narrowed.mask as string[] } }] }
  }
  if (typeof value !== "string") {
    return failure("bind_value_invalid", { expected: "value: a sha256:… address, or null to unbind", observed: typeof value })
  }
  const bound = resolve(read, state, value)
  if (bound === undefined) {
    return failure("name_unknown", {
      observed: value.slice(0, 80),
      expected: "a sha256:… address, a standing name, or a path through a tree (seed/system.md)",
    })
  }
  if (read(bound) === undefined) {
    return failure("block_unknown", { observed: bound })
  }
  // config registers take a block address like any binding; the FOLD
  // classifies reserved names into config — the handler records, folds read.
  // The typed block part makes the pin a parent of the recorded result: the
  // exposure law carries a re-binding into every closure by itself
  return { content: [{ kind: "json", value: { name, block: bound as string } }, { kind: "block", block: bound }] }
}

/** load: read a name's block into context. Applies nothing, restores nothing. */
const load: Handler = ({ read, state, args }) => {
  const input = argsOf(args)
  const name = input["name"]
  if (typeof name !== "string") return failure("load_name_invalid", { expected: "name: a standing name or a sha256:… address" })
  if (name === "tools") {
    return failure("register_not_a_block", {
      hint: "tools is the PSW mask — a list of instruction names, standing in your registers region; it has no address to load",
    })
  }
  const target = resolve(read, state, name)
  if (target === undefined) {
    if ((CONFIG_PINS as readonly string[]).includes(name)) {
      return failure("register_unset", { register: name, hint: `this control register holds no pin; bind ${name} sets it` })
    }
    return failure("name_unknown", {
      observed: name.slice(0, 80),
      expected: "a standing name, a sha256:… address, a register (system), or a path through a tree (seed/system.md)",
    })
  }
  const block = read(target)
  if (block === undefined) return failure("block_unknown", { observed: target })
  return { content: [{ kind: "json", value: { loaded: target as string, kind: block.body.kind } }, ...contentOfBody(block.body)] }
}

/** boot: power on a NEW head — write its boot block, the base of every
 * future fold. Grants resolve in the parent's bindings: child ⊆ parent by
 * construction; inheritance is unrepresentable. Restart does not exist. */
const boot: Handler = ({ read, state, headOf, args }) => {
  const input = argsOf(args)
  const name = input["name"]
  if (typeof name !== "string" || name === "") {
    return failure("boot_name_invalid", { expected: "name: the new head's address" })
  }
  if (reservedHead(name)) {
    return failure("head_name_reserved", {
      head: name,
      hint: "the machine's namespaces are reserved; standing data lives there — pick another name",
    })
  }
  if (headOf(name as HeadId) !== undefined) {
    return failure("head_name_taken", {
      head: name,
      hint: "restart does not exist: a trace continues or ends — to talk to it send, to end it close, new work is a new boot",
    })
  }
  const bindings: { [key: string]: string } = {}
  const granted = input["bindings"]
  if (granted !== undefined) {
    if (typeof granted !== "object" || granted === null || Array.isArray(granted)) {
      return failure("boot_bindings_invalid", { expected: "bindings: { name: address-or-parent-name }" })
    }
    for (const [key, value] of Object.entries(granted as { [key: string]: Json })) {
      if (CONFIG_NAMES.includes(key)) {
        return failure("boot_grant_reserved", { name: key, hint: "reserved names configure — hand them in config, not bindings" })
      }
      if (typeof value !== "string") return failure("boot_grant_invalid", { name: key })
      const resolved = resolve(read, state, value)
      if (resolved === undefined || read(resolved) === undefined) {
        return failure("boot_grant_unknown", { name: key, observed: value.slice(0, 80) })
      }
      bindings[key] = resolved as string
    }
  }
  const config: { system?: Hash; model?: Hash; after?: Hash; tools?: readonly Name[] } = {}
  const rawConfig = argsOf(input["config"] ?? {})
  for (const field of CONFIG_PINS) {
    const value = rawConfig[field]
    if (value === undefined) continue
    if (typeof value !== "string") return failure("boot_config_invalid", { field })
    const resolved = resolve(read, state, value)
    if (resolved === undefined) return failure("boot_config_unknown", { field, observed: value.slice(0, 80) })
    config[field] = resolved
  }
  // attenuation crosses boot (§7): the child authority is bounded by the
  // parent standing mask, and omission is not an escape hatch
  if (rawConfig["tools"] !== undefined) {
    const narrowed = narrowMask(rawConfig["tools"] ?? null, state.config.tools)
    if (narrowed.refused !== undefined) return narrowed.refused
    config.tools = narrowed.mask as readonly Name[]
  } else if (state.config.tools !== undefined) {
    config.tools = [...state.config.tools]
  }
  const child = name as HeadId
  // §7: the boot block's parents are the base and the table's pins — the
  // one parent rule lays both, so a closure carries the whole boot
  const drafts: Draft[] = [draftOf(child, { kind: "boot", bindings, config: config as BootConfig }, "machine", state.tip)]
  const opening = input["input"]
  if (typeof opening === "string" && opening !== "") {
    drafts.push(draftOf(child, { kind: "input", content: [{ kind: "text", text: opening }] }, "machine"))
  }
  if (input["wait"] === true) {
    // the monitor-wait: no ack now — this trap's own result will be the
    // callee's final, paired by the debt program at its close
    return { content: [], appends: drafts, defer: true }
  }
  return { content: [{ kind: "json", value: { booted: name } }], appends: drafts }
}

/** send: deliver a block into another head's input queue — one-way. The
 * acknowledgment tells the truth: enqueued, not answered (§6). */
const send: Handler = ({ read, state, headOf, args }) => {
  const input = argsOf(args)
  const to = input["to"]
  if (typeof to !== "string") return failure("send_to_invalid", { expected: "to: the target head" })
  const target = headOf(to as HeadId)
  if (target === undefined) return failure("head_unknown", { head: to })
  if (target.status !== "open") {
    return failure("head_closed", { head: to, hint: "the trace stays readable but takes no input" })
  }
  const value = input["value"]
  let content: Content
  if (typeof value === "string") {
    const pinned = resolve(read, state, value)
    if (pinned !== undefined && read(pinned) !== undefined) content = [{ kind: "block", block: pinned }]
    else content = [{ kind: "text", text: value }]
  } else if (value !== undefined && value !== null) {
    content = [{ kind: "json", value }]
  } else {
    return failure("send_value_missing", { expected: "value: text, JSON, an address, or a standing name" })
  }
  const draft = draftOf(to as HeadId, { kind: "input", content }, "machine")
  return {
    content: [
      { kind: "json", value: { enqueued: to, note: "this is not a reply; answers, if any, arrive as future inputs" } },
    ],
    appends: [draft],
  }
}

/** close: end a trace with a terminal, forever. Self-close needs no draft —
 * the answered close-trap on the head's own trace IS the terminal; a
 * foreign close lands the same pair on the target's trace. */
const close: Handler = ({ self, headOf, args }) => {
  const input = argsOf(args)
  const named = input["head"]
  const target = typeof named === "string" && named !== "" ? (named as HeadId) : self
  if (target === self) {
    return { content: [{ kind: "json", value: { closed: target as string } }] }
  }
  const state = headOf(target)
  if (state === undefined) return failure("head_unknown", { head: target })
  if (state.status !== "open") return { content: [{ kind: "json", value: { closed: target as string, already: true } }] }
  return {
    content: [{ kind: "json", value: { closed: target as string } }],
    appends: closeDrafts(target, state.tip, "machine"),
  }
}

export const TRAP_TABLE: Readonly<{ [tool: string]: Handler }> = { bind, load, boot, send, close }
