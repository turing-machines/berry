import type { JsonValue } from "../core/json.ts"
import { isJsonObject } from "../core/json.ts"
import type { BlockId } from "../core/codec.ts"
import { type BindingKey, type HeadName, type ToolName, bindingKeyFrom } from "../core/names.ts"
import { type Block } from "../core/block.ts"
import { foldBindingView } from "../core/binding-view.ts"
import { createHeadState } from "../core/head.ts"
import type { RecordStore } from "../ports/record-store.ts"
import type { SystoolTable } from "./systool-table.ts"
import { bindPairBlocks, messageBlock } from "./changes.ts"
import { machineProvenance } from "./types.ts"

/**
 * Boot (§10): a store with no local Heads boots by creating one root Head
 * from an identity message supplied by composition — Machine has no default
 * identity text. Initial bindings use ordinary sys_bind pairs with machine
 * provenance; boot has no privileged binding format. Reopening continues
 * local Heads and never replays boot; composition reconciles its seeds
 * through new ordinary records, but never overwrites a key whose latest
 * valid binding call is LLM-authored.
 */
export type SeedInstruction = Readonly<{
  key: BindingKey
  text: string
}>

export type SeedTool = Readonly<{
  name: ToolName
  description: string
  input: JsonValue
  /** Declared stdout framing; omitted means newline records (§7). */
  stream?: "lines" | "whole"
  /** Declared artifact media type, fixed or read from the named input
   * field of each call (§7). */
  mediaType?: string
  mediaTypeFrom?: string
  implementation: string
}>

export type SeedContent = Readonly<{
  identity: string
  head: HeadName
  instructions: readonly SeedInstruction[]
  tools: readonly SeedTool[]
}>

const instructionBlock = (text: string, tip: BlockId | undefined): Block =>
  messageBlock({ role: "system", parts: [{ kind: "text", text }] }, machineProvenance("seed"), tip)

/** The binding value of a seeded tool; framing and the artifact-type
 * declaration ride in it (§7). */
const toolDescriptor = (tool: SeedTool): JsonValue => ({
  description: tool.description,
  input: tool.input,
  ...(tool.stream !== undefined ? { stream: tool.stream } : {}),
  ...(tool.mediaType !== undefined ? { mediaType: tool.mediaType } : {}),
  ...(tool.mediaTypeFrom !== undefined ? { mediaTypeFrom: tool.mediaTypeFrom } : {}),
})

/** The machine's own name, first among the standing prefixes: `prefix/`
 * entries project in key order, and no seed key sorts before this one. */
const IDENTITY_KEY = bindingKeyFrom("prefix/identity")

const implementationBlock = (text: string, tip: BlockId | undefined): Block =>
  messageBlock({ role: "assistant", parts: [{ kind: "text", text }] }, machineProvenance("seed"), tip)

const firstText = (payload: JsonValue): string | undefined => {
  if (!isJsonObject(payload)) return undefined
  const parts = payload["parts"]
  if (!Array.isArray(parts) || parts.length === 0) return undefined
  const part = parts[0]
  if (!isJsonObject(part) || typeof part["text"] !== "string") return undefined
  return part["text"]
}

export const boot = async (records: RecordStore, table: SystoolTable, seed: SeedContent): Promise<void> => {
  const snapshot = await records.snapshot()
  for await (const _existing of records.listHeads(snapshot)) {
    await reconcile(records, seed)
    return
  }

  // Fresh boot: identity root, systool exposure, instructions, tools — one
  // atomic commit creating the root Head.
  const blocks: Block[] = []
  const identity = instructionBlock(seed.identity, undefined)
  blocks.push(identity)
  let tip: BlockId = identity.id

  // THE IDENTITY IS BOUND LIKE EVERYTHING ELSE. Standing state reaches the
  // model through BINDINGS, which project by address — the block is read
  // from the store whether or not it stands in the window, by hash or by
  // name alike. That is what makes compaction safe: move the window's floor
  // anywhere and the prefix, the tools and every other addressed projection
  // are untouched. The identity was the one piece with no binding at all,
  // reaching the model only by being the oldest block on the trajectory —
  // so the first floor laid in front of it would have taken the machine's
  // own name away, silently.
  const named = bindPairBlocks(tip, { key: IDENTITY_KEY, at: { block: identity.id } }, identity.id, "seed")
  blocks.push(named.call, named.result)
  tip = named.tip

  for (const contract of table.contracts()) {
    const pair = bindPairBlocks(tip, { key: bindingKeyFrom(`tools/${contract.name}`), value: true }, undefined, "seed")
    blocks.push(pair.call, pair.result)
    tip = pair.tip
  }
  for (const instruction of seed.instructions) {
    const content = instructionBlock(instruction.text, tip)
    blocks.push(content)
    const pair = bindPairBlocks(content.id, { key: instruction.key, at: { block: content.id } }, content.id, "seed")
    blocks.push(pair.call, pair.result)
    tip = pair.tip
  }
  for (const tool of seed.tools) {
    const implementation = implementationBlock(tool.implementation, tip)
    blocks.push(implementation)
    const pair = bindPairBlocks(
      implementation.id,
      {
        key: bindingKeyFrom(`tools/${tool.name}`),
        value: toolDescriptor(tool),
        at: { block: implementation.id },
      },
      implementation.id,
      "seed",
    )
    blocks.push(pair.call, pair.result)
    tip = pair.tip
  }

  await records.commit({
    blocks,
    applyRefs: [],
    headChanges: [{ kind: "create", state: createHeadState(seed.head, tip) }],
  })
}

/**
 * Idempotent seed reconciliation (§10): add a missing seed or replace one
 * whose latest valid binding call is still Machine-authored. An LLM-authored
 * change or clear relinquishes composition ownership.
 */
const reconcile = async (records: RecordStore, seed: SeedContent): Promise<void> => {
  const snapshot = await records.snapshot()
  const head = await records.getHead(snapshot, seed.head)
  if (head === undefined || head.status !== "open") return
  const getBlock = (id: BlockId) => records.getBlock(snapshot, id)
  const view = await foldBindingView(getBlock, head.tip)

  let tip = head.tip
  const blocks: Block[] = []

  const machineOwned = async (key: BindingKey): Promise<boolean> => {
    const current = view.get(key)
    if (current === undefined) return true
    const result = await getBlock(current.result)
    return result !== undefined && result.provenance.kind === "machine"
  }

  for (const instruction of [{ key: IDENTITY_KEY, text: seed.identity }, ...seed.instructions]) {
    const current = view.get(instruction.key)
    if (current?.at !== undefined && "block" in current.at) {
      const target = await getBlock(current.at.block)
      if (target !== undefined && firstText(target.payload) === instruction.text) continue
    }
    if (!(await machineOwned(instruction.key))) continue
    const content = instructionBlock(instruction.text, tip)
    blocks.push(content)
    const pair = bindPairBlocks(content.id, { key: instruction.key, at: { block: content.id } }, content.id, "seed")
    blocks.push(pair.call, pair.result)
    tip = pair.tip
  }

  for (const tool of seed.tools) {
    const key = bindingKeyFrom(`tools/${tool.name}`)
    const current = view.get(key)
    if (current?.at !== undefined && "block" in current.at) {
      const target = await getBlock(current.at.block)
      const sameDescriptor =
        isJsonObject(current.value ?? null) &&
        (current.value as { [k: string]: JsonValue })["description"] === tool.description
      if (target !== undefined && firstText(target.payload) === tool.implementation && sameDescriptor) continue
    }
    if (!(await machineOwned(key))) continue
    const implementation = implementationBlock(tool.implementation, tip)
    blocks.push(implementation)
    const pair = bindPairBlocks(
      implementation.id,
      { key, value: toolDescriptor(tool), at: { block: implementation.id } },
      implementation.id,
      "seed",
    )
    blocks.push(pair.call, pair.result)
    tip = pair.tip
  }

  if (blocks.length === 0) return
  await records.commit({
    blocks,
    applyRefs: [],
    headChanges: [
      {
        kind: "advance",
        name: seed.head,
        expectedTip: head.tip,
        expectedEpoch: head.epoch,
        nextTip: tip,
        dequeueCount: 0,
      },
    ],
  })
}
