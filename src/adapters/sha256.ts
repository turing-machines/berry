import { createHash } from 'node:crypto'

import type { Address } from '../core/ports.ts'

/**
 * The address function of the frozen wire format (docs/block.md §4):
 * full-width sha256 over RFC 8785 canonical JSON, in two domain-tagged
 * levels — the header commits to the payload by the payload's own hash. A
 * chain therefore verifies from headers alone, history can be pruned without
 * losing verifiability, and a proof need not reveal the payloads it walks
 * past; the tags keep one hash from ever denoting two kinds — a payload
 * crafted to read as a header still hashes into a different space (the
 * git-object-type / CT-prefix lesson). The container names this function
 * "sha256-jcs".
 */

/**
 * RFC 8785 canonical JSON, emitted directly as text — never through a JS
 * object: rebuilding one would let ECMAScript re-order integer-like keys
 * numerically and silently break the mandated UTF-16 code-unit order.
 * Mirrors JSON.stringify semantics for scalars and non-JSON leaves (dropped
 * in objects, null in arrays); undefined only for a non-JSON root.
 */
const canon = (v: unknown): string | undefined => {
  if (v === null || typeof v === 'boolean' || typeof v === 'number' || typeof v === 'string')
    return JSON.stringify(v)
  if (Array.isArray(v)) return `[${v.map((x) => canon(x) ?? 'null').join(',')}]`
  if (typeof v === 'object')
    return `{${Object.keys(v)
      .sort()
      .flatMap((k) => {
        const s = canon((v as Record<string, unknown>)[k])
        return s === undefined ? [] : [`${JSON.stringify(k)}:${s}`]
      })
      .join(',')}}`
  return undefined
}

const hash = (s: string): string => createHash('sha256').update(s).digest('hex')

/** The container's name for this address function (the tape header line). */
export const ADDRESS_ID = 'sha256-jcs'

export const sha256: Address = (body) => {
  const payload = canon(body.payload)
  if (payload === undefined) throw new Error('a block payload must be a JSON value')
  const header = canon({
    type: body.type,
    by: body.by,
    parents: body.parents,
    payload: hash('berry:payload\n' + payload),
  })!
  return hash('berry:header\n' + header)
}
