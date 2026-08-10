import type { JsonValue } from "./json.ts"
import type { Fault } from "./fault.ts"
import type { ToolName } from "./names.ts"
import { toolNameFrom } from "./names.ts"
import type { BlockAddress } from "./address.ts"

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

/** One projected tool (§14.5): a granted systool or a user declaration.
 * The shape is core's — MMI composes over it without importing Machine
 * (§17.3). */
export type ToolEntry =
  | Readonly<{ kind: "user"; descriptor: JsonValue; at: BlockAddress }>
  | Readonly<{ kind: "sys"; contract: SystoolContract }>

export type ProjectedTool = Readonly<{ tool: ToolName; entry: ToolEntry }>

export type ToolProjection = Readonly<{
  tools: readonly ProjectedTool[]
  /** Deterministic context notices (§14.5): one malformed optional
   * projection never blocks Window or the remaining tools. */
  notices: readonly Fault[]
}>

/** The one address fragment every contract's schema speaks (§8.1). */
export const ADDRESS_SCHEMA = {
  description: 'an address: a ref name ("code/x") follows the name, a digest ("sha256:<hex>") pins exactly; { ref } / { block } objects read the same',
  type: ["string", "object"],
} as const

const address = ADDRESS_SCHEMA

/**
 * Core owns the `sys_ref` and `sys_bind` contracts — the storage-native
 * transitions it must validate and fold without importing MMI — including
 * their canonical ToolNames (§17.5). Machine owns every other contract.
 */
export const SYS_REF = toolNameFrom("sys_ref")
export const SYS_BIND = toolNameFrom("sys_bind")

export const SYS_REF_CONTRACT: SystoolContract = {
  name: SYS_REF,
  description:
    "Set or clear a durable movable name for a block. `at` omitted names this pass's assistant text; `at: null` clears the name.",
  input: {
    type: "object",
    properties: {
      name: { type: "string", description: "slash-separated ref name, e.g. code/search" },
      at: { ...address, description: address.description + "; null clears" },
    },
    required: ["name"],
  },
  pins: ["at"],
  success: "ref",
  requires: null,
}

export const SYS_BIND_CONTRACT: SystoolContract = {
  name: SYS_BIND,
  description:
    "Bind one trajectory-local key to a value and/or a block address. `value: null` clears the key. Later bindings shadow earlier ones on this trajectory.",
  input: {
    type: "object",
    properties: {
      key: { type: "string", description: "slash-separated binding key, e.g. prefix/task or tools/search" },
      value: { description: "any JSON value; null clears" },
      at: address,
    },
    required: ["key"],
  },
  pins: ["at"],
  success: "binding",
  requires: null,
}
