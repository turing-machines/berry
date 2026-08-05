import type { Block, Hash } from '../block.ts'
import type { Budgets } from '../budgets.ts'
import { input } from '../image.ts'
import type { Message, Redactor, TapeReader } from '../ports.ts'

/**
 * The window: the machine's MMU — the perception plane of the ACI
 * (docs/aci.md). Linearizes a trajectory of the unbounded tape into bounded
 * messages for a concrete step. Fill from the newest block backwards
 * until the budget runs out; clip any oversized block, leaving a pointer
 * to read the whole of it by hash. Nothing is lost — only unseen.
 *
 * THE FRESHNESS LAW, for words: the current exchange — everything since
 * the outside input that opened it, the opening run included — reads
 * WHOLE, clipped only at the window's own share; older blocks pay the
 * block rent, their tails one sys_read away. Rationing what a turn just
 * earned re-runs the work instead of re-reading it (the refetch tape:
 * three fetches of one page, each clipped to the same 4k the window had
 * room to exceed). The one outside-input predicate decides freshness
 * here exactly as it does for the focus's byte budgets.
 *
 * All pure functions. Rust: free fns over &impl TapeReader.
 */

export const clip = (text: string, hash: Hash, budget: number): string =>
  text.length <= budget
    ? text
    : `${text.slice(0, budget)}\n… [clipped at ${budget} of ${text.length} chars — sys_read("${hash}", {from: ${budget}}) continues]`

/**
 * A data block's face — the ONE spelling of a raw-bytes head, spoken
 * wherever a projection must name bytes it does not inline (three
 * inline copies once stood across the quote reader, the window and the
 * focus's reread).
 */
export const dataHead = (
  at: Hash,
  by: string,
  p: { size?: number; media?: string; name?: string },
): string =>
  `[${at} data by ${by}] ${p.size ?? '?'} bytes${p.media ? ` (${p.media})` : ''}${p.name ? ` ${p.name}` : ''}`

/**
 * What a block SPEAKS when another block quotes it: a message its words, a
 * result its output, a data block its decoded text — or its byte head when
 * the bytes are not text. The one reader every quoting projection shares.
 */
export const spoken = (tape: TapeReader, at: Hash): string | undefined => {
  const b = tape.get(at)
  if (!b) return undefined
  if (b.type === 'result') return String((b.payload as { output?: unknown })?.output ?? '')
  if (b.type === 'data')
    return (
      tape.text(at) ?? dataHead(at, b.by, b.payload as { size?: number; media?: string; name?: string })
    )
  return typeof b.payload === 'string' ? b.payload : undefined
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
      text: dataHead(b.hash, b.by, { size, media, name }),
      ...(media ? { media } : {}),
      ...(blob ? { blob } : {}),
    }
  }
  return null // set and ref blocks are acts, not conversation
}

/**
 * The messages of a trajectory: walk the first-parent path from the tip —
 * the line IS the conversation, authorship notwithstanding. `stop` is the
 * isolation policy: walking ends there (exclusive), so a callee given its
 * call site sees only its own trajectory (args in, steps out). `floor` is the
 * line's own ground — the view/floor cell: the named block is shown and
 * the walk ends after it (inclusive), the way a summary stands for what
 * it summarizes. Older blocks are unseen, never lost. A floor not on this
 * chain is simply never met — the budget alone bounds the window then.
 * `owner` is whose view this is — the freshness law's author test; without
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
  // of input blocks that opened the exchange, the same walk as the focus's.
  const cap = Math.max(budgets.block, budgets.window >> 2)
  let opened = false
  let fresh = true

  for (const b of tape.trajectory(tip)) {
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

/**
 * The boundary redactor over a step's VIEW. A secret's value always
 * lands BEFORE its declaration — the machine cannot know a secret
 * before it is told — so the paste that introduced it stays raw in its
 * block forever (append-only, content-addressed), and the projection
 * is the boundary that remains: every look re-reads the tape through
 * the redactor, so a later declaration scrubs every future sight of
 * the earlier paste (the tg-bridge tape: the BotFather message, token
 * inline, landed before sys_set("secret/TG_TOKEN") existed — and every
 * later window re-served it raw, one retype away from a second
 * landing). One redactor pass over the whole view, not one per message
 * — the credential scan re-reads a mutable environment every call, so
 * the call count is the cost. EVERY model-visible field passes: text,
 * call args, result output (the materialized quote rides there) — a
 * scrub that covered only .text re-served a pre-declaration retype
 * through the call channel forever, while the same value in prose was
 * masked. NUL never occurs in a block's text or in a credential, so
 * the seam survives the scrub intact.
 */
export function scrub<M>(redact: Redactor, view: M[]): M[] {
  const slots: Array<{ m: Record<string, unknown>; key: string }> = []
  for (const m of view as Array<Record<string, unknown>>)
    for (const key of ['text', 'args', 'output'])
      if (typeof m[key] === 'string') slots.push({ m, key })
  if (!slots.length) return view
  const joined = slots.map((s) => s.m[s.key] as string).join('\u0000')
  const red = redact(joined)
  if (red !== joined) {
    const parts = red.split('\u0000')
    // The seam count is the correctness proof; a redactor that ever ate
    // one would misfile every text after it — fall back to the slow walk.
    if (parts.length === slots.length) parts.forEach((t, i) => (slots[i]!.m[slots[i]!.key] = t))
    else for (const s of slots) s.m[s.key] = redact(s.m[s.key] as string)
  }
  return view
}

export const stringify = (v: unknown): string =>
  typeof v === 'string' ? v : JSON.stringify(v, null, 2)
