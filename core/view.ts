import type { Block, Hash } from './block.ts'
import { input } from './image.ts'
import type { Args, Message, TapeReader } from './ports.ts'

/**
 * The view: the machine's MMU. Linearizes a branch of the unbounded tape into
 * bounded messages for a concrete step. Fill from the newest block
 * backwards until the budget runs out; clip any oversized block, leaving a
 * pointer to read the whole of it by hash. Nothing is lost — only unseen.
 *
 * THE FRESHNESS LAW, for words: the current exchange — everything since
 * the outside input that opened it, the opening run included — reads
 * WHOLE, clipped only at the window's own share; older blocks pay the
 * block rent, their tails one sys_read away. Rationing what a turn just
 * earned re-runs the work instead of re-reading it (the refetch tape:
 * three fetches of one page, each clipped to the same 4k the window had
 * room to exceed). The one outside-input predicate decides freshness
 * here exactly as it does for the eye's byte budgets.
 *
 * All pure functions. Rust: free fns over &impl TapeReader.
 */

export type Budgets = {
  window: number // total window budget, characters
  block: number // single block budget before clipping
  mediaItems: number // data blocks of the current exchange materialized as bytes for the model
  mediaBytes: number // base64 characters of materialized media a step may carry, across all items
  turnSteps: number // steps a turn may take
  toolSteps: number // steps a called tool may take
  depth: number // call nesting
  procs: number // peripheral processes alive at once
  lines: number // lines this machine steps at once, the root included
  sync: number // ms a synchronous code call is awaited before it degrades to a detached run
  pipe: number // chars one process may land on its line before it is killed for flooding
  rewake: number // ms before an infrastructure-killed turn re-earns its wake; doubles while the weather lasts, capped at 16x
}

export const BUDGETS: Budgets = {
  window: 60_000,
  block: 4_000,
  mediaItems: 3,
  mediaBytes: 4_000_000, // ≈3 MB of raw bytes — several screenshots, never a runaway upload
  turnSteps: 64,
  toolSteps: 64,
  depth: 4,
  procs: 8,
  lines: 8,
  sync: 120_000,
  pipe: 256_000,
  rewake: 30_000,
}

export const clip = (text: string, hash: Hash, budget: number): string =>
  text.length <= budget
    ? text
    : `${text.slice(0, budget)}\n… [clipped at ${budget} of ${text.length} chars — sys_read("${hash}", {from: ${budget}}) continues]`

/**
 * What a block SPEAKS when another block quotes it: a message its words, a
 * result its output, a data block its decoded text — or its byte head when
 * the bytes are not text. The one reader every quoting projection shares.
 */
export const spoken = (tape: TapeReader, at: Hash): string | undefined => {
  const b = tape.get(at)
  if (!b) return undefined
  if (b.type === 'result') return String((b.payload as { output?: unknown })?.output ?? '')
  if (b.type === 'data') {
    const { size, media, name } = b.payload as { size?: number; media?: string; name?: string }
    return (
      tape.text(at) ??
      `[${at} data by ${b.by}] ${size ?? '?'} bytes${media ? ` (${media})` : ''}${name ? ` ${name}` : ''}`
    )
  }
  return typeof b.payload === 'string' ? b.payload : undefined
}

/**
 * The settlement signature — the machine's own exit envelope: a user
 * block whose author is a run reporting its OWN end ("[process X
 * done/fault/ended] …"). A settlement is MAIL — it earns its turn like
 * any input — but it is never URGENCY: it reports work already
 * finished, so it cuts no running sync wait and stales no composed
 * reply. Before this reader every exit notice counted as a fresh word,
 * and the machine woke itself on its own echoes: a sleep-probe's wait
 * was cut by the corpse notice of the PREVIOUS probe, the cut degraded
 * the probe into a line whose own exit cut the next wait — twenty-five
 * degraded bash lines in one session, even a file edit degraded
 * mid-write (the probe-avalanche tape). One reader, like closes(): a
 * projection deciding settlement-ness by its own rule is how the
 * avalanche returns.
 */
export const settles = (b: Block): boolean => {
  if (b.type !== 'user') return false
  const p = b.payload as { head?: unknown } | string | null
  const head = typeof p === 'string' ? p : typeof p?.head === 'string' ? p.head : ''
  return head.startsWith(`[process ${b.by} `)
}

/**
 * A block's face and a breath of its content — what every binding and
 * every birth ack states, so a name bound to the wrong block — or a
 * spawn running the wrong text — is visible AT THE ACT, not at the
 * first read that meets it: a bare ref lands on a throwaway status
 * line, a respawn lands on a line's last words, and only the ack can
 * say so while the author still looks.
 */
export function glimpse(tape: TapeReader, at: Hash): string {
  const b = tape.get(at)
  if (!b) return '(missing)'
  if (b.type === 'data') {
    const { size, media, name } = b.payload as { size?: number; media?: string; name?: string }
    return `data${name ? ` "${name}"` : ''} (${size ?? '?'} bytes${media ? `, ${media}` : ''})`
  }
  const line = (spoken(tape, at) ?? stringify(b.payload)).replace(/\s+/g, ' ').trim()
  const cut = line.length > 72 ? `${line.slice(0, 72)}…` : line
  return `${b.type} by ${b.by}${cut ? `: "${cut}"` : ' (empty)'}`
}

/**
 * The quote a block carries, materialized — the ONE implementation of the
 * quote rule's discriminator, shared by every projection (the window, the
 * displays, the CLI): a user envelope `{head}` merging a line speaks the
 * merged tip; a merged result WITHOUT output speaks its callee's tip.
 * Undefined for every block that quotes nothing. A projection deciding
 * this by its own rule is how a display comes to lie about the tape.
 */
export const quoteText = (tape: TapeReader, b: Block): string | undefined => {
  if (b.type === 'user') {
    const head = (b.payload as { head?: unknown } | null)?.head
    if (typeof head === 'string' && b.parents[1])
      return spoken(tape, b.parents[1]) ?? `(nothing spoken at ${b.parents[1]})`
    return undefined
  }
  if (b.type === 'result') {
    const { output } = b.payload as { output?: unknown }
    if (output === undefined && b.parents[1])
      return spoken(tape, b.parents[1]) ?? `(nothing spoken at ${b.parents[1]})`
  }
  return undefined
}

/**
 * A block, rendered as a message: the role IS the block's type — one
 * lexicon from the tape through the messages to the wire.
 *
 * THE QUOTE RULE — the tape carries addresses; the window carries content.
 * A user payload `{head}` is a quoting message: the envelope line rides
 * the block, its content is the merged line's tip, materialized here the
 * way a data block's bytes are (a process's delivery, the port's report). A
 * merged result WITHOUT output speaks its callee's tip the same way — the
 * reply lives once, on the line that said it. A string payload and an
 * inline output are literal words, never quoted. The clip hint names the
 * QUOTED block, so the continuation reads the original.
 */
const item = (tape: TapeReader, b: Block, budget: number): Message | null => {
  if (b.type === 'user') {
    const quote = quoteText(tape, b)
    if (quote !== undefined)
      return {
        role: 'user',
        text: `${(b.payload as { head: string }).head} ${clip(quote, b.parents[1]!, budget)}`,
      }
    // A malformed object payload reads as its JSON — never "[object Object]".
    return { role: 'user', text: clip(stringify(b.payload), b.hash, budget) }
  }
  if (b.type === 'assistant')
    return { role: 'assistant', text: clip(String(b.payload), b.hash, budget) }
  if (b.type === 'call') {
    const { id, name, args } = b.payload as { id: string; name: string; args: string }
    return { role: 'call', id, tool: name, args: String(args ?? '') }
  }
  if (b.type === 'result') {
    const { id, name, output } = b.payload as { id: string; name: string; output?: string }
    const quote = quoteText(tape, b)
    if (quote !== undefined)
      return { role: 'result', id, tool: name, output: clip(quote, b.parents[1]!, budget) }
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
 * `owner` is whose eye this is — the freshness law's author test; without
 * it any non-core word opens the exchange, the spectator's reading.
 */
export function messages(
  tape: TapeReader,
  tip: Hash | undefined,
  budgets: Budgets,
  stop?: Hash,
  floor?: Hash,
  owner?: string,
): Message[] {
  const items: Message[] = []
  let budget = budgets.window
  // The current exchange's clip: a share of the window, never below the
  // rent — derived, not a knob. Newest-first through the contiguous run
  // of input blocks that opened the exchange, the same walk as the eye's.
  const cap = Math.max(budgets.block, budgets.window >> 2)
  let opened = false
  let fresh = true

  for (const b of tape.chain(tip)) {
    if (b.hash === stop) break
    if (fresh) {
      const outside = input(b, owner)
      if (opened && !outside) fresh = false
      else if (outside) opened = true
    }
    // Everything conversation-shaped ON the line is the line's context,
    // whoever authored it: words, bytes, calls and results alike — a
    // surface call the periphery ran is an act the owner must see, or it
    // could never repair a broken button. Acts that are not conversation
    // (set, ref, config) are dropped by item() below.
    let it = item(tape, b, fresh ? cap : budgets.block)
    if (it) {
      let size = JSON.stringify(it).length
      if (size > budget && fresh) {
        // Generosity never starves the walk below it: an oversized fresh
        // block falls back to the rent before the window closes on it.
        it = item(tape, b, budgets.block)!
        size = JSON.stringify(it).length
      }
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

/**
 * What something spawns or runs with — the caller's args read charitably,
 * total over every shape a model says: an object is named args, a bare
 * string (JSON or not) is the words themselves, an array is positional,
 * a scalar speaks as text. The caller's words never silently vanish into
 * an empty opening — the shape every drop-to-{} bug grew from.
 */
export const argsOf = (v: unknown): Args => {
  const raw = typeof v === 'string' ? tryParse(v) : v
  if (raw == null) return {}
  if (Array.isArray(raw)) return raw
  if (typeof raw === 'object') return raw as Record<string, unknown>
  return String(raw)
}

export const tryParse = (s: string): unknown => {
  try {
    return JSON.parse(s)
  } catch {
    return s
  }
}
