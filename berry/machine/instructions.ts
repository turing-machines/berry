import type { Hash, Json } from "../tape/hash.ts"
import { readHashText } from "../tape/hash.ts"
import type { BootConfig, Content, Draft, HeadId, Name, Provenance } from "../tape/block.ts"
import { CONFIG_NAMES, CONFIG_PINS, contentOfBody, draftOf, reservedHead } from "../tape/block.ts"
import type { BlockReader, HeadState } from "./fold.ts"

/**
 * The trap table (§4, §11): the machine's instructions. A service is handed
 * READ access only and returns content plus drafts — the step appends
 * (§10.5: a trap does not write). Effects are records: `bind` has no side
 * effect at all — the fold reads its recorded result; `boot` and `send`
 * return drafts the step lands.
 */

export type ServiceContext = Readonly<{
  read: BlockReader
  self: HeadId
  state: HeadState
  headOf: (head: HeadId) => HeadState | undefined
  args: Json
}>

export type ServiceOutcome = Readonly<{
  content: Content
  appends?: readonly Draft[]
}>

/** A service may reach the world (§4: the privileged layer executes by
 * the table) — so it may be asynchronous; it still only READS the machine
 * and returns content plus drafts. */
export type Service = (ctx: ServiceContext) => ServiceOutcome | Promise<ServiceOutcome>

/** The one fault envelope: `fault` names the violated law; the rest teaches
 * the mending act at the point of failure — one flat shape everywhere. */
const failure = (fault: string, detail: { readonly [key: string]: Json }): ServiceOutcome => ({
  content: [{ kind: "json", value: { fault, ...detail } }],
})

/** The one composer of a close-trap output (§4, §8): the pair lands on the
 * closing head's own trace whoever asked — the fold reads one shape. */
export const closeTrapDraft = (head: HeadId, tip: Hash, provenance: Provenance): Draft =>
  draftOf(
    head,
    { kind: "output", completion: { stop: "trap", content: [], call: { tool: "close", args: { head: head as string } } } },
    provenance,
    tip,
  )

const argsOf = (args: Json): { readonly [key: string]: Json } =>
  typeof args === "object" && args !== null && !Array.isArray(args) ? (args as { [key: string]: Json }) : {}

/** The addressing law (§2.1), spelled once: a spelled address pins; any
 * other text resolves as a standing name in the caller's bindings. */
const resolve = (state: HeadState, value: string): Hash | undefined =>
  readHashText(value) ?? state.bindings.get(value)

/** bind: bind a name to a block; null unbinds. The recorded result IS the
 * effect — the fold reads it. Narrowing `tools` may never remove `bind`
 * itself: self-lockout is unrepresentable (§7). */
const bind: Service = ({ read, state, args }) => {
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
    if (!Array.isArray(value) || value.some((held) => typeof held !== "string")) {
      return failure("tools_mask_invalid", { expected: "value: an array of instruction names" })
    }
    const names = value as string[]
    if (!names.includes("bind")) {
      return failure("attenuation_monotone", {
        expected: "the mask may never remove bind — a head can always move its own bindings",
      })
    }
    const standing = state.config.tools
    if (standing !== undefined) {
      const wide = new Set(standing)
      const escapees = names.filter((held) => !wide.has(held))
      if (escapees.length > 0) {
        return failure("attenuation_monotone", { observed: escapees, expected: "the mask can only narrow" })
      }
    }
    return { content: [{ kind: "json", value: { name, block: null, tools: names } }] }
  }
  if (typeof value !== "string") {
    return failure("bind_value_invalid", { expected: "value: a sha256:… address, or null to unbind", observed: typeof value })
  }
  const bound = resolve(state, value)
  if (bound === undefined) {
    return failure("name_unknown", { observed: value.slice(0, 80), expected: "a sha256:… address or a standing name" })
  }
  if (read(bound) === undefined) {
    return failure("block_unknown", { observed: bound })
  }
  // config registers take a block address like any binding; the FOLD
  // classifies reserved names into config — the service records, folds read.
  // The typed block part makes the pin a parent of the recorded result: the
  // exposure law carries a re-binding into every closure by itself
  return { content: [{ kind: "json", value: { name, block: bound as string } }, { kind: "block", block: bound }] }
}

/** load: read a name's block into context. Applies nothing, restores nothing. */
const load: Service = ({ read, state, args }) => {
  const input = argsOf(args)
  const name = input["name"]
  if (typeof name !== "string") return failure("load_name_invalid", { expected: "name: a standing name or a sha256:… address" })
  const target = resolve(state, name)
  if (target === undefined) return failure("name_unknown", { observed: name.slice(0, 80) })
  const block = read(target)
  if (block === undefined) return failure("block_unknown", { observed: target })
  return { content: [{ kind: "json", value: { loaded: target as string, kind: block.body.kind } }, ...contentOfBody(block.body)] }
}

/** boot: power on a NEW head — write its boot block, the base of every
 * future fold. Grants resolve in the parent's bindings: child ⊆ parent by
 * construction; inheritance is unrepresentable. Restart does not exist. */
const boot: Service = ({ read, state, headOf, args }) => {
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
      const resolved = resolve(state, value)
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
    const resolved = resolve(state, value)
    if (resolved === undefined) return failure("boot_config_unknown", { field, observed: value.slice(0, 80) })
    config[field] = resolved
  }
  if (rawConfig["tools"] !== undefined) {
    const tools = rawConfig["tools"]
    if (!Array.isArray(tools) || tools.some((held) => typeof held !== "string")) {
      return failure("boot_config_invalid", { field: "tools" })
    }
    if (!tools.includes("bind")) {
      return failure("attenuation_monotone", {
        expected: "the mask may never remove bind — a head can always move its own bindings",
      })
    }
    config.tools = tools as string[]
  }
  // attenuation crosses boot (§7): the child authority is bounded by the
  // parent standing mask, and omission is not an escape hatch
  const standing = state.config.tools
  if (standing !== undefined) {
    if (config.tools === undefined) {
      config.tools = [...standing]
    } else {
      const wide = new Set(standing)
      const escapees = config.tools.filter((held) => !wide.has(held))
      if (escapees.length > 0) {
        return failure("attenuation_monotone", { observed: escapees, expected: "a child mask can only narrow the parent mask" })
      }
    }
  }
  const child = name as HeadId
  // §7: the boot block's parents are the base and the table's pins — the
  // one parent rule lays both, so a closure carries the whole boot
  const drafts: Draft[] = [draftOf(child, { kind: "boot", bindings, config: config as BootConfig }, "machine", state.tip)]
  const opening = input["input"]
  if (typeof opening === "string" && opening !== "") {
    drafts.push(draftOf(child, { kind: "input", content: [{ kind: "text", text: opening }] }, "machine"))
  }
  return { content: [{ kind: "json", value: { booted: name } }], appends: drafts }
}

/** send: deliver a block into another head's input queue — one-way. The
 * acknowledgment tells the truth: enqueued, not answered (§6). */
const send: Service = ({ read, state, headOf, args }) => {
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
    const pinned = resolve(state, value)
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
const close: Service = ({ self, headOf, args }) => {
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
    appends: [closeTrapDraft(target, state.tip, "machine")], // the step pairs it on the target's trace
  }
}

export const TRAP_TABLE: Readonly<{ [tool: string]: Service }> = { bind, load, boot, send, close }
