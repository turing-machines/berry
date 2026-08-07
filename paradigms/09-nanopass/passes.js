/**
 * A nanopass pipeline. Each pass does ONE job and declares the shape it
 * accepts and the shape it produces. The pipeline is DATA — a list you can
 * print, slice, and bisect — never a chain of calls buried in a function.
 *
 * The example is the real problem: turning tape blocks into the context a
 * language processor sees. Today that path is one wide walk; here it is
 * seven small ones.
 */

/** A shape is a predicate that FAILS. A shape that only warns is a comment. */
export const shape = (name, pred) => ({ name, pred })

export const pass = (name, from, to, run) => ({ name, from, to, run })

export const BLOCKS = shape('blocks[]', (v) => Array.isArray(v) && v.every((b) => typeof b?.type === 'string'))
export const MESSAGES = shape('messages[]', (v) => Array.isArray(v) && v.every((m) => typeof m?.role === 'string'))
export const CONTEXT = shape('context', (v) => v && Array.isArray(v.messages) && typeof v.bytes === 'number')

export const run = (pipeline, input, { trace = false } = {}) => {
  let value = input
  const steps = []
  for (const p of pipeline) {
    if (!p.from.pred(value))
      throw new Error(`pass "${p.name}" was handed something that is not ${p.from.name}`)
    value = p.run(value)
    if (!p.to.pred(value))
      throw new Error(`pass "${p.name}" produced something that is not ${p.to.name}`)
    if (trace) steps.push({ pass: p.name, value: structuredClone(value) })
  }
  return trace ? { value, steps } : value
}

/** Bisecting a bad output is mechanical: run the prefix, look, extend. */
export const upTo = (pipeline, name) => {
  const i = pipeline.findIndex((p) => p.name === name)
  if (i === -1) throw new Error(`no pass named "${name}" — pipeline: ${pipeline.map((p) => p.name).join(' → ')}`)
  return pipeline.slice(0, i + 1)
}

// ── the seven passes ────────────────────────────────────────────────────────

export const PIPELINE = [
  pass('floor', BLOCKS, BLOCKS, (blocks) => {
    const i = blocks.findIndex((b) => b.floor)
    return i === -1 ? blocks : blocks.slice(i)
  }),

  pass('drop-stale', BLOCKS, BLOCKS, (blocks) => blocks.filter((b) => !b.stale)),

  pass('to-messages', BLOCKS, MESSAGES, (blocks) =>
    blocks.map((b) =>
      b.type === 'data'
        ? { role: 'user', text: `[${b.name}: ${b.size} bytes]`, blob: b.blob }
        : { role: b.type === 'assistant' ? 'assistant' : 'user', text: String(b.payload ?? '') },
    ),
  ),

  pass('quote', MESSAGES, MESSAGES, (ms) =>
    ms.map((m) => (m.quoted ? { ...m, text: `> ${m.text.replaceAll('\n', '\n> ')}` } : m)),
  ),

  pass('admit-bytes', MESSAGES, MESSAGES, (ms) => {
    // The focus: only the newest data block's bytes ride along.
    const last = ms.findLastIndex((m) => m.blob)
    return ms.map((m, i) => (m.blob && i !== last ? { role: m.role, text: m.text } : m))
  }),

  pass('clip', MESSAGES, MESSAGES, (ms) =>
    ms.map((m) => (m.text.length > 60 ? { ...m, text: `${m.text.slice(0, 60)}… [clipped]` } : m)),
  ),

  pass('redact', MESSAGES, MESSAGES, (ms) =>
    ms.map((m) => ({ ...m, text: m.text.replaceAll(/sk-[A-Za-z0-9]+/g, (s) => `[secret: ${s.length} chars redacted]`) })),
  ),

  pass('measure', MESSAGES, CONTEXT, (ms) => ({
    messages: ms,
    bytes: ms.reduce((n, m) => n + m.text.length, 0),
  })),
]
