import { fault } from "./fault.ts"
import type { BlockId } from "./codec.ts"
import type { Block } from "./block.ts"
import { MESSAGE_TYPE } from "./block.ts"
import type { BindingKey, ToolName } from "./names.ts"
import { bindingKeyFrom, toolNameFrom } from "./names.ts"
import type { BlockAddress } from "./address.ts"
import type { BindingValue } from "./binding.ts"
import { decodeBindingRecord } from "./binding.ts"
import { SYS_BIND } from "./contracts.ts"
import { decodeMessage } from "./message.ts"

/** A settled binding as the view holds it (§9): the canonical record plus
 * the result block that carries it. */
export type Binding = Readonly<{
  key: BindingKey
  value?: BindingValue
  address?: BlockAddress
  result: BlockId
}>

export type BindingView = ReadonlyMap<BindingKey, Binding>

export type BlockReader = (id: BlockId) => Block | undefined

/**
 * BindingView is derived, never stored (§9.2): a pure fold along
 * `parents[0]` of successful results whose calls satisfy the exact
 * `sys_bind` contract. Later results shadow earlier; null removes; merge
 * parents import nothing — the walk never leaves the first-parent path;
 * a field named `binding` on any other result is inert. Non-success
 * changes no view (§9.3).
 */
export const foldBindingView = (reader: BlockReader, tip: BlockId | undefined): BindingView => {
  const decided = new Set<string>()
  const view = new Map<BindingKey, Binding>()
  let cursor = tip
  while (cursor !== undefined) {
    const block = reader(cursor)
    if (block === undefined) throw fault("graph_parent_unknown", { parent: cursor })
    const record = readSettledBinding(block, reader)
    if (record !== undefined && !decided.has(record.key)) {
      decided.add(record.key)
      if (record.value !== null) {
        const settled: Binding =
          record.value !== undefined
            ? record.address !== undefined
              ? { key: record.key, value: record.value, address: record.address, result: block.id }
              : { key: record.key, value: record.value, result: block.id }
            : { key: record.key, address: record.address as BlockAddress, result: block.id }
        view.set(record.key, settled)
      }
    }
    cursor = block.parents[0]
  }
  return view
}

/** The one reader of a settled sys_bind result (§9.2-3): the fold and
 * every audit consume it, so no second mechanism can disagree. Returns
 * undefined for anything that is not a successful result of a lawful
 * `sys_bind` call — a `binding` field elsewhere stays inert. */
export const readSettledBinding = (block: Block, reader: BlockReader) => {
  if (block.type !== MESSAGE_TYPE) return undefined
  const message = decodeMessage(block.payload)
  if (message.role !== "tool_result" || message.status !== "ok") return undefined
  const raw = message.extension["binding"]
  if (raw === undefined) return undefined
  const call = reader(message.call)
  if (call === undefined || call.type !== MESSAGE_TYPE) return undefined
  const callMessage = decodeMessage(call.payload)
  if (callMessage.role !== "tool_call" || (callMessage.tool as string) !== (SYS_BIND as string) || callMessage.targets === null) {
    return undefined // inert on any other record (§9.2)
  }
  try {
    return decodeBindingRecord(raw)
  } catch {
    return undefined // §9.2: an undecodable claim is inert — an imported forgery never wedges the fold
  }
}

/**
 * Recognized keys (§9.5): `prefix/*` (ordered standing system content),
 * `tools/*` (tool declaration, §14.1: the suffix is the ToolName through
 * one canonical constructor), `window/after` (exclusive Window boundary),
 * `model/config` (one inline ModelConfig). Every other key is inert stored
 * state whatever its suffix. A tools key whose suffix is no lawful
 * ToolName is a malformed declaration, not an inert one (§14.5).
 */
export const WINDOW_AFTER_KEY = bindingKeyFrom("window/after")
export const MODEL_CONFIG_KEY = bindingKeyFrom("model/config")
export const PREFIX_NAMESPACE = "prefix/"
export const TOOLS_NAMESPACE = "tools/"
/** The machine-authored Prefix keys (§13.3): the branch entry and the
 * spawn note — writers name them from here, never as literals. */
export const PREFIX_ENTRY_KEY = bindingKeyFrom(`${PREFIX_NAMESPACE}entry`)
export const PREFIX_HEAD_KEY = bindingKeyFrom(`${PREFIX_NAMESPACE}head`)

/** BindingKey for a tool declaration (§14.1): `tools/<name>`. */
export const toolBindingKey = (tool: ToolName): BindingKey => bindingKeyFrom(`${TOOLS_NAMESPACE}${tool}`)

export type KeyClass =
  | Readonly<{ kind: "prefix" }>
  | Readonly<{ kind: "tool"; tool: ToolName }>
  | Readonly<{ kind: "tool-malformed" }>
  | Readonly<{ kind: "window-after" }>
  | Readonly<{ kind: "model-config" }>
  | Readonly<{ kind: "inert" }>

export const classifyKey = (key: BindingKey): KeyClass => {
  if (key.startsWith(PREFIX_NAMESPACE)) return { kind: "prefix" }
  if (key.startsWith(TOOLS_NAMESPACE)) {
    try {
      return { kind: "tool", tool: toolNameFrom(key.slice(TOOLS_NAMESPACE.length)) }
    } catch {
      return { kind: "tool-malformed" }
    }
  }
  if (key === WINDOW_AFTER_KEY) return { kind: "window-after" }
  if (key === MODEL_CONFIG_KEY) return { kind: "model-config" }
  return { kind: "inert" }
}

/** Prefix and tools order by canonical key byte order (§9.7) — never Map
 * iteration, filesystem order or adapter whim. Key names are ASCII, so
 * UTF-16 compare is byte compare. */
export const inCanonicalKeyOrder = (view: BindingView): readonly Binding[] =>
  [...view.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
