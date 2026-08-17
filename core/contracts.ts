import type { JsonValue } from "./json.ts"
import type { Fault } from "./fault.ts"
import type { BlockId } from "./codec.ts"
import type { ToolName } from "./names.ts"
import { SYS_LOAD, SYS_STORE, SYSTEM_KEY_SPELLINGS } from "./store.ts"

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
 * the canonical descriptor object plus the implementation block its
 * `body` names (§14.1). The shape is core's — MMI composes over it
 * without importing Machine (§17.3). */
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
 * the map it must validate and fold without importing MMI —
 * including their canonical ToolNames (§17.5, minted in store.ts beside
 * the fold). Machine owns every other contract. The schemas speak VERBAL
 * KEYS only (§8.1): a digest in `sys_load`'s key is a charitable
 * forensic reading, never the taught shape.
 */
export { SYS_LOAD, SYS_STORE } from "./store.ts"

/** §8.2: the one wording of the value parameter — every systool content
 * input teaches the same three readings, so the gesture is ONE fact to
 * learn, not one per tool. */
export const VALUE_DESCRIPTION =
  "the content: literal text or JSON to store as a new block, a sha256:… block id to link, or a standing key name to link its block — links never copy; graph:<id-or-key> is the same link made explicit and works in EVERY tool parameter"

export const SYS_STORE_CONTRACT: SystoolContract = {
  name: SYS_STORE,
  // §9.1: the class list DERIVES from the one classifier's constants —
  // a hand-restated list here once taught four classes while the
  // machine recognized five.
  description: `Store a value and bind a key to it in your map: literal content mints a block in the store, a sha256:… id or a standing key name links an existing block. System keys configure (${SYSTEM_KEY_SPELLINGS.join(", ")}); any other key is yours. value: null clears the binding.`,
  input: {
    type: "object",
    properties: {
      key: { type: "string", description: 'the key, e.g. "tools/search", "context" or "notes/plan"' },
      value: { description: `${VALUE_DESCRIPTION}; a tools/* key takes its descriptor object here — its body field carries the implementation the same ways, graph:<address> included; null clears the key` },
    },
    required: ["key", "value"],
  },
  pins: ["block"],
  success: "store",
  requires: null,
}

export const SYS_LOAD_CONTRACT: SystoolContract = {
  name: SYS_LOAD,
  description: "Load a key's exact content into the context, resolved through your map. A sha256:… block id loads that block from the store directly, past the map.",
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
