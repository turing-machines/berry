import { fault } from "./fault.ts"
import type { BlockId } from "./codec.ts"
import { type Block, verifyBlock } from "./block.ts"

/**
 * Deterministic parent construction (§3): the primary parent first (law 1),
 * then operation-required attachments in contract order, then payload-codec
 * references in codec order. Only exact duplicate IDs are skipped; there is
 * no reachability search or transitive minimization.
 */
export const buildParents = (
  primary: BlockId | undefined,
  required: readonly BlockId[],
  references: readonly BlockId[],
): readonly BlockId[] => {
  const parents: BlockId[] = []
  const seen = new Set<string>()
  const push = (id: BlockId): void => {
    if (seen.has(id)) return
    seen.add(id)
    parents.push(id)
  }
  if (primary !== undefined) push(primary)
  for (const id of required) push(id)
  for (const id of references) push(id)
  return parents
}

export type GetBlock = (id: BlockId) => Promise<Block | undefined>

/** Walk the first-parent path from a tip toward the root (§1: a trajectory
 * is a graph property). Faults on a missing interior block. */
export async function* walkFirstParent(get: GetBlock, tip: BlockId): AsyncGenerator<Block, void, void> {
  let cursor: BlockId | undefined = tip
  while (cursor !== undefined) {
    const block = await get(cursor)
    if (block === undefined) {
      throw fault("trajectory_broken", { missing: cursor })
    }
    yield block
    cursor = block.parents[0]
  }
}

/**
 * Commit topology validation (§3 graph law 4): every parent already exists
 * in the store or earlier in the same topologically ordered commit. Self,
 * forward and missing parents are invalid. Each block's ID is recomputed
 * from canonical bytes on admission.
 */
export const validateCommitTopology = async (
  blocks: readonly Block[],
  hasBlock: (id: BlockId) => Promise<boolean>,
): Promise<void> => {
  const inCommit = new Set<string>()
  for (const block of blocks) {
    verifyBlock(block)
    for (const parent of block.parents) {
      if (parent === block.id) {
        throw fault("graph_parent_self", { block: block.id })
      }
      if (!inCommit.has(parent) && !(await hasBlock(parent))) {
        throw fault("graph_parent_missing", { block: block.id, parent })
      }
    }
    inCommit.add(block.id)
  }
}
