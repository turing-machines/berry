import type { JsonValue } from "./json.ts"
import type { Fault } from "./fault.ts"
import type { BlockId } from "./codec.ts"
import type { ToolName } from "./names.ts"
import { SYS_LOAD, SYS_STORE } from "./store.ts"

/**
 * The serializable systool contract (§14.1): the Model-facing description and
 * input schema, the pinned-input fields admission resolves into `targets`,
 * the exact success field (§15) and the required composition capability
 * (§19.6). Handlers live only in the SystoolTable (§17.3). Within one codec
 * version a ToolName denotes one stable contract (§17.4).
 */
export type SystoolContract = Readonly<{
  name: ToolName
  description: string
  input: JsonValue
  pins: readonly string[]
  success: string
  requires: string | null
}>

/** One projected tool (§14.5): a granted systool or a user declaration —
 * descriptor plus the implementation block its store entry pins (§8.5).
 * The shape is core's — MMI composes over it without importing Machine
 * (§17.3). */
export type ToolEntry =
  | Readonly<{ kind: "user"; descriptor: JsonValue; block: BlockId }>
  | Readonly<{ kind: "sys"; contract: SystoolContract }>

export type ProjectedTool = Readonly<{ tool: ToolName; entry: ToolEntry }>

export type ToolProjection = Readonly<{
  tools: readonly ProjectedTool[]
  /** Deterministic context notices (§14.5): one malformed optional
   * projection never blocks Window or the remaining tools. */
  notices: readonly Fault[]
}>

/**
 * Core owns the `sys_store` and `sys_load` contracts — the two ends of
 * the trajectory store it must validate and fold without importing MMI —
 * including their canonical ToolNames (§17.5, minted in store.ts beside
 * the fold). Machine owns every other contract. The schemas speak VERBAL
 * KEYS only (§8.1): a digest in `sys_load`'s key is a charitable
 * forensic reading, never the taught shape.
 */
export { SYS_LOAD, SYS_STORE } from "./store.ts"

export const SYS_STORE_CONTRACT: SystoolContract = {
  name: SYS_STORE,
  description:
    "Store under a key: the block in focus — the message you just wrote, or the block you last loaded — or an inline value, or both. System keys configure (tools/*, prefix/*, model/config, window/after); any other key is yours. value: null clears the key.",
  input: {
    type: "object",
    properties: {
      key: { type: "string", description: 'the key, e.g. "tools/search", "prefix/task" or "notes/plan"' },
      value: { description: "optional inline value; a tools/* key takes its descriptor here; null clears the key" },
    },
    required: ["key"],
  },
  pins: ["block"],
  success: "store",
  requires: null,
}

export const SYS_LOAD_CONTRACT: SystoolContract = {
  name: SYS_LOAD,
  description: "Load a key's exact content into the context and into focus — what you load is what the next call acts on.",
  input: {
    type: "object",
    properties: {
      key: { type: "string", description: 'the key, e.g. "notes/plan"' },
    },
    required: ["key"],
  },
  pins: ["block"],
  success: "parts",
  requires: null,
}
