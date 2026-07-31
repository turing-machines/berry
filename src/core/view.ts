import type { Block, Hash } from './block.ts'
import type { TapeReader, TranscriptItem } from './ports.ts'

/**
 * The view: the machine's MMU. Linearizes a branch of the unbounded tape into
 * a bounded transcript for a concrete step. Fill from the newest block
 * backwards until the budget runs out; clip any oversized block, leaving a
 * pointer to read the whole of it by hash. Nothing is lost — only unseen.
 *
 * All pure functions. Rust: free fns over &impl TapeReader.
 */

export type Budgets = {
  window: number // total transcript budget, characters
  block: number // single block budget before clipping
  turnSteps: number // steps a turn may take
  toolSteps: number // steps a called tool may take
  depth: number // call nesting
}

export const BUDGETS: Budgets = {
  window: 60_000,
  block: 4_000,
  turnSteps: 24,
  toolSteps: 64,
  depth: 4,
}

export const clip = (text: string, hash: Hash, budget: number): string =>
  text.length <= budget
    ? text
    : `${text.slice(0, budget)}\n… [clipped at ${budget} of ${text.length} chars — read("${hash}", {from: ${budget}}) continues]`

const item = (b: Block, budget: number): TranscriptItem | null => {
  if (b.type === 'user') return { kind: 'user', text: clip(String(b.payload), b.hash, budget) }
  if (b.type === 'assistant') return { kind: 'agent', text: clip(String(b.payload), b.hash, budget) }
  if (b.type === 'call') {
    const { id, name, args } = b.payload as { id: string; name: string; args: string }
    return { kind: 'call', id, tool: name, args: String(args ?? '') }
  }
  if (b.type === 'result') {
    const { id, name, output } = b.payload as { id: string; name: string; output: string }
    return { kind: 'result', id, tool: name, output: clip(String(output), b.hash, budget) }
  }
  return null // mount, ref, and data blocks are acts and bytes, not conversation
}

/**
 * The transcript of a branch: walk the first-parent chain from the tip,
 * keeping the branch's own flow — what its owner produced and what came from
 * outside. `stop` is the isolation policy: walking ends there, so a callee
 * given its call site sees only its own branch (args in, steps out).
 */
export function transcript(
  tape: TapeReader,
  tip: Hash | undefined,
  owner: string,
  budgets: Budgets,
  stop?: Hash,
): TranscriptItem[] {
  const items: TranscriptItem[] = []
  let budget = budgets.window

  for (const b of tape.chain(tip)) {
    if (b.hash === stop) break
    if (b.by !== owner && b.type !== 'user') continue
    const it = item(b, budgets.block)
    if (!it) continue
    const size = JSON.stringify(it).length
    if (size > budget) break
    budget -= size
    items.unshift(it)
  }

  // A result whose call fell outside the window would be an orphan.
  while (items[0]?.kind === 'result') items.shift()
  return items
}

/**
 * Substitute ${param} in a prompt body. Case-insensitive on purpose: code
 * bodies see params upper-cased as env vars, and models write ${TOPIC} for a
 * param named "topic" — matching loosely removes silently empty substitutions.
 */
export function substitute(body: string, args: Record<string, unknown>): string {
  const lower = new Map(Object.entries(args).map(([k, v]) => [k.toLowerCase(), v]))
  return body.replace(/\$\{(\w+)\}/g, (whole, key: string) => {
    const value = args[key] ?? lower.get(key.toLowerCase())
    return value === undefined ? whole : String(value)
  })
}

export const stringify = (v: unknown): string =>
  typeof v === 'string' ? v : JSON.stringify(v, null, 2)

export const tryParse = (s: string): unknown => {
  try {
    return JSON.parse(s)
  } catch {
    return s
  }
}
