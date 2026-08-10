import type { JsonValue } from "../core/json.ts"
import type { Fault } from "../core/fault.ts"
import type { BlockId } from "../core/codec.ts"
import type { Block } from "../core/block.ts"
import { Block as BlockClass, MESSAGE_TYPE } from "../core/block.ts"
import { decodeMessage } from "../core/message.ts"
import { exposedBlockIds } from "../core/graph.ts"
import type { HeadName } from "../core/names.ts"
import type { HeadState } from "../core/head.ts"
import type { HeadChange, RecordCommit } from "../core/store-model.ts"
import { Head } from "./head.ts"
import { terminalChain } from "./unfinished.ts"

type Reader = (id: BlockId) => Block | undefined
type HeadReader = (name: HeadName) => HeadState | undefined

/** What a dispatched call settles as, before the commit is composed —
 * dispatch, recovery and the §14.6 inert path all reduce to this one
 * shape. `resultParents` overrides the payload's exposed parents (the
 * Computer fan-out, §14.13). */
export type SettledCall = Readonly<{
  payload: JsonValue
  extraBlocks: readonly Block[]
  otherHeads: readonly HeadChange[]
  closeSelf: boolean
  resultParents?: readonly BlockId[]
}>

export type CallSettlement = Readonly<{
  commit: RecordCommit
  result: Block
  /** The result block plus any terminal chain — the own advance's tip. */
  tip: BlockId
}>

/** An enqueue-shaped change: no transition, only arrivals (§6.5). */
const isEnqueueShape = (change: HeadChange): boolean =>
  change.expect !== null &&
  change.tip === change.expect.tip &&
  change.epoch === change.expect.epoch &&
  change.status === "open" &&
  change.dequeued === 0

/**
 * The one composer of a call's settlement commit (§14.15c): dispatch and
 * recovery share it, so a resumed call and a fresh one can never differ
 * in shape. It renders the result block chained at `fromTip`, derives
 * `applyRefs` for a successful `ref` extension (§8.4), terminalizes the
 * batch's later calls on a self-close (§6.7), and folds an enqueue the
 * settling Head addressed to itself into its own advance — a commit
 * carries one change per Head (§5.2), so a self-send is the advance
 * carrying its own arrival, never a second change on the same name.
 */
export const composeCallSettlement = (
  args: Readonly<{
    read: Reader
    heads: HeadReader
    /** The expected own state — the fence every commit carries (§16.2). */
    state: HeadState
    fromTip: BlockId
    provenance: Readonly<{ kind: string; data: JsonValue }>
    settled: SettledCall
    /** The batch's later calls, terminalized on a self-close (§6.7). */
    remaining: readonly Block[]
    closeCause: Fault
  }>,
): CallSettlement => {
  const { settled } = args
  const result = BlockClass.create({
    type: MESSAGE_TYPE,
    payload: settled.payload,
    provenance: args.provenance,
    parents: [args.fromTip, ...(settled.resultParents ?? exposedBlockIds(MESSAGE_TYPE, settled.payload))],
  })
  const decoded = decodeMessage(result.payload)
  const applyRefs =
    decoded.role === "tool_result" && decoded.status === "ok" && decoded.extension["ref"] !== undefined
      ? [result.id] // §8.4: applied through applyRefs in the same commit
      : []

  const selfArrivals: BlockId[] = []
  const foreign: HeadChange[] = []
  for (const change of settled.otherHeads) {
    if (change.name === args.state.name && isEnqueueShape(change)) selfArrivals.push(...change.enqueued)
    else foreign.push(change)
  }

  // §6.7: a self-close commits its own success there and terminalizes
  // only the others — the batch's later calls end in the same commit.
  let tip: BlockId = result.id
  let terminalBlocks: readonly Block[] = []
  if (settled.closeSelf) {
    const chain = terminalChain(args.read, args.heads, args.remaining, result.id, args.closeCause)
    terminalBlocks = chain.blocks
    foreign.push(...chain.changes)
    tip = chain.tip
  }

  return {
    result,
    tip,
    commit: {
      blocks: [...settled.extraBlocks, result, ...terminalBlocks],
      applyRefs,
      headChanges: [new Head(args.state).advance(tip, 0, selfArrivals, settled.closeSelf), ...foreign],
    },
  }
}
