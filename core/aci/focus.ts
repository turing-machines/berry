import type { Hash } from '../block.ts'
import type { Budgets } from '../budgets.ts'
import { input } from '../image.ts'
import type { BlobStore, Message, TapeReader } from '../ports.ts'
import type { Line } from '../tape.ts'
import { dataHead } from './window.ts'

/**
 * The focus: what bytes a step actually carries — the perception plane
 * of the ACI, beside the window (docs/aci.md): the window decides which
 * MESSAGES stand in the context, the focus decides which data blocks'
 * BYTES ride along. This module hides ONE decision — which data blocks
 * materialize as bytes and which stand as text heads — behind two
 * budgets (items and base64 characters) and one freshness law.
 * Invariant: the tape carries the address; the step carries the pixels —
 * memory only, never a second copy on the tape.
 */

export type FocusDeps = {
  tape: TapeReader
  blobs: BlobStore
  /** The modalities the model natively sees beyond text. */
  modalities: string[]
  budgets: Budgets
}

export class Focus {
  /**
   * Data blocks read, per line — read IS the act of refocusing that
   * line's view. Scoped by line handle, never machine-global: a callee's
   * read aims the callee's focus, a spawned line's read never re-aims
   * main's, and main's next turn never blinds a running callee. Turn
   * state belongs to the line that owns it.
   */
  private readonly sets = new WeakMap<Line, Set<Hash>>()
  private readonly deps: FocusDeps

  constructor(deps: FocusDeps) {
    this.deps = deps
  }

  of(line: Line): Set<Hash> {
    let s = this.sets.get(line)
    if (!s) this.sets.set(line, (s = new Set()))
    return s
  }

  /**
   * Admission: materialize data blocks as bytes, for the modalities the
   * model declares. Modality is capability, not policy: an unsupported or
   * over-budget block stays a text head, exactly what a text-only model
   * sees.
   *
   * The default reach is the CURRENT EXCHANGE: data blocks since the
   * last outside input — the attachments that opened it included — carry
   * bytes; older ones stand as heads, one sys_read from the focus. Without
   * this bound a glanced-at screenshot rides every later step of the
   * session as a standing rent. Freshness is decided by the one
   * outside-input predicate the reactive law and the seal share; and
   * bytes are BUDGETED — items alone bound nothing when one block can be
   * megabytes, so the base64 a step carries is capped across all items,
   * freshest first.
   */
  admit(line: Line, owner: string, items: Message[]): Message[] {
    const { tape, blobs, modalities: supports, budgets } = this.deps
    if (!supports.length) return items
    let slots = budgets.mediaItems
    let budget = budgets.mediaBytes
    // The current exchange: newest-first to the opening outside input,
    // through the contiguous run of input blocks that opened it (an
    // upload rides just before the words that ask about it).
    const fresh = new Set<string>()
    let opened = false
    for (const b of tape.trajectory(line.tip)) {
      const outside = input(b, owner)
      if (opened && !outside) break
      if (outside) opened = true
      const blob = b.type === 'data' ? (b.payload as { blob?: string })?.blob : undefined
      if (blob) fresh.add(blob)
    }
    // Bytes the model asked for (read) outrank bytes that merely scrolled
    // by — a reread data block re-enters the focus even from far off-window
    // and from exchanges long past.
    const seen = new Set<string>()
    for (const hash of [...this.of(line)].reverse()) {
      if (slots <= 0) break
      const b = tape.get(hash)
      if (b?.type !== 'data') continue
      const { blob, size, media, name } = b.payload as {
        blob?: string
        size?: number
        media?: string
        name?: string
      }
      if (!media || !blob || !supports.some((p) => media.startsWith(p))) continue
      const bytes = blobs.load(blob)
      if (bytes === undefined) continue
      seen.add(blob)
      const head = dataHead(hash, b.by, { size, media, name })
      if (bytes.length > budget) {
        // An explicit ask deserves the answer stated: the head returns,
        // the bytes did not fit beside what is already admitted.
        items.push({ role: 'data', text: `${head} — reread, but beyond the focus's byte budget this step`, media, blob })
        continue
      }
      budget -= bytes.length
      items.push({ role: 'data', text: `${head} — reread, in view`, media, blob, bytes })
      slots--
    }
    for (let i = items.length - 1; i >= 0 && slots > 0; i--) {
      const it = items[i]!
      if (it.role !== 'data' || !it.media || !it.blob || it.bytes) continue
      if (!fresh.has(it.blob)) continue
      if (seen.has(it.blob) || !supports.some((p) => it.media!.startsWith(p))) continue
      const bytes = blobs.load(it.blob)
      if (bytes === undefined || bytes.length > budget) continue
      budget -= bytes.length
      items[i] = { ...it, bytes }
      slots--
    }
    return items
  }
}
