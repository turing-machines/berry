/**
 * ERROR DISCIPLINE — three notations, and the rule for choosing.
 *
 *   throw    for a broken CONTRACT: the caller made a mistake it could
 *            have avoided. Unwinding is correct; nobody should continue.
 *   Result   for an EXPECTED outcome: "not found", "refused", "too big".
 *            These are values, and a caller must be forced to look.
 *   total    for FOREIGN INPUT: never throw on text somebody else wrote.
 *            Read every shape their priors produce, or return a stated
 *            absence — never a crash, never a silent empty success.
 *
 * The third is the one that matters for a machine with a stochastic
 * processor in it, and it is the one most codebases never write down.
 */

// ── Result: the expected outcome as a value ────────────────────────────────

export const ok = (value) => ({ ok: true, value })
export const err = (fault) => ({ ok: false, fault })

/** Forces the caller to handle both — the point of the notation. */
export const match = (r, { ok: onOk, err: onErr }) => (r.ok ? onOk(r.value) : onErr(r.fault))

export const map = (r, fn) => (r.ok ? ok(fn(r.value)) : r)
export const chain = (r, fn) => (r.ok ? fn(r.value) : r)

// ── the fault text law ─────────────────────────────────────────────────────

/**
 * A fault teaches at the point of failure. Three parts, always:
 *   1. the violated concept — what rule was broken, in the system's words
 *   2. the mending act — the exact call that would have worked
 *   3. the WORLD — what actually stood there, so the caller can orient
 *
 * The test of a fault: N identical faults in a row mean the text does not
 * teach. Count them; that number is a bug report about the text itself.
 */
export const fault = ({ concept, mend, world }) =>
  err(`${concept}${world ? ` — ${world}` : ''}${mend ? `. ${mend}` : ''}`)

export const resolve = (table, address) => {
  if (typeof address !== 'string' || !address)
    // Broken contract: the caller passed nothing. Throwing is right.
    throw new TypeError('resolve needs an address')
  if (address in table) return ok(table[address])
  // Expected outcome: an address that names nothing is ordinary, and the
  // fault states the world (what IS known) instead of a bare miss.
  return fault({
    concept: `nothing named "${address}"`,
    world: `known: ${Object.keys(table).join(', ') || '(none)'}`,
    mend: 'Bind it first, or pass an exact address',
  })
}

// ── total readers: never throw on foreign text ─────────────────────────────

/**
 * Charitable and TOTAL: every shape a model's priors produce is read, and
 * an unreadable one becomes a stated absence — never an exception into a
 * dispatcher, never a silent `{}`.
 *
 * Each accepted shape below is here because a real transcript produced it.
 * That is the discipline: a reader grows by evidence, not by imagination.
 */
export const readArgs = (raw) => {
  if (raw === null || raw === undefined) return {}
  if (typeof raw === 'object') return Array.isArray(raw) ? { _: raw } : raw
  if (typeof raw !== 'string') return { _: raw }
  const text = raw.trim()
  if (!text) return {}
  try {
    const parsed = JSON.parse(text)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : { _: parsed }
  } catch {
    // A bare string IS the ask — dropping it to {} once woke a whole agent
    // to an empty request. The charitable read is the correct read.
    return { _: text }
  }
}

/** Never mask a defect with an empty success: worst answer < fault < charity. */
export const readGrantList = (raw) => {
  if (Array.isArray(raw)) return raw.map(String)
  if (typeof raw === 'string') return raw.split(/[,\s]+/).filter(Boolean)
  if (raw && typeof raw === 'object') return Object.keys(raw)
  return []
}
