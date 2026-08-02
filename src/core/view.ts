import type { Block, Hash } from './block.ts'
import type { Message, TapeReader } from './ports.ts'

/**
 * The view: the machine's MMU. Linearizes a branch of the unbounded tape into
 * bounded messages for a concrete step. Fill from the newest block
 * backwards until the budget runs out; clip any oversized block, leaving a
 * pointer to read the whole of it by hash. Nothing is lost — only unseen.
 *
 * All pure functions. Rust: free fns over &impl TapeReader.
 */

export type Budgets = {
  window: number // total window budget, characters
  block: number // single block budget before clipping
  mediaItems: number // newest data blocks materialized as bytes for the model
  turnSteps: number // steps a turn may take
  toolSteps: number // steps a called tool may take
  depth: number // call nesting
  jobs: number // detached jobs alive at once
}

export const BUDGETS: Budgets = {
  window: 60_000,
  block: 4_000,
  mediaItems: 3,
  turnSteps: 24,
  toolSteps: 64,
  depth: 4,
  jobs: 8,
}

export const clip = (text: string, hash: Hash, budget: number): string =>
  text.length <= budget
    ? text
    : `${text.slice(0, budget)}\n… [clipped at ${budget} of ${text.length} chars — sys_read("${hash}", {from: ${budget}}) continues]`

/** A block, rendered as a message: the role IS the block's type — one
 * lexicon from the tape through the messages to the wire. */
const item = (b: Block, budget: number): Message | null => {
  if (b.type === 'user') return { role: 'user', text: clip(String(b.payload), b.hash, budget) }
  if (b.type === 'assistant')
    return { role: 'assistant', text: clip(String(b.payload), b.hash, budget) }
  if (b.type === 'call') {
    const { id, name, args } = b.payload as { id: string; name: string; args: string }
    return { role: 'call', id, tool: name, args: String(args ?? '') }
  }
  if (b.type === 'result') {
    const { id, name, output } = b.payload as { id: string; name: string; output: string }
    return { role: 'result', id, tool: name, output: clip(String(output), b.hash, budget) }
  }
  if (b.type === 'data') {
    const { blob, size, media, name } = b.payload as {
      blob?: string
      size?: number
      media?: string
      name?: string
    }
    return {
      role: 'data',
      text: `[${b.hash} data by ${b.by}] ${size ?? '?'} bytes${media ? ` (${media})` : ''}${name ? ` ${name}` : ''}`,
      ...(media ? { media } : {}),
      ...(blob ? { blob } : {}),
    }
  }
  return null // set and ref blocks are acts, not conversation
}

/**
 * The messages of a branch: walk the first-parent chain from the tip —
 * the line IS the conversation, authorship notwithstanding. `stop` is the
 * isolation policy: walking ends there (exclusive), so a callee given its
 * call site sees only its own branch (args in, steps out). `floor` is the
 * line's own ground — the view/floor cell: the named block is shown and
 * the walk ends after it (inclusive), the way a summary stands for what
 * it summarizes. Older blocks are unseen, never lost. A floor not on this
 * chain is simply never met — the budget alone bounds the window then.
 */
export function messages(
  tape: TapeReader,
  tip: Hash | undefined,
  budgets: Budgets,
  stop?: Hash,
  floor?: Hash,
): Message[] {
  const items: Message[] = []
  let budget = budgets.window

  for (const b of tape.chain(tip)) {
    if (b.hash === stop) break
    // Everything conversation-shaped ON the line is the line's context,
    // whoever authored it: words, bytes, calls and results alike — a
    // surface call the periphery ran is an act the owner must see, or it
    // could never repair a broken button. Acts that are not conversation
    // (set, ref, config) are dropped by item() below.
    const it = item(b, budgets.block)
    if (it) {
      const size = JSON.stringify(it).length
      if (size > budget) break
      budget -= size
      items.unshift(it)
    }
    if (b.hash === floor) break
  }

  // A result whose call fell outside the window would be an orphan.
  while (items[0]?.role === 'result') items.shift()
  return items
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
