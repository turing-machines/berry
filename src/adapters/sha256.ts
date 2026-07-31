import { createHash } from 'node:crypto'

import type { Address } from '../core/ports.ts'

/**
 * Content addressing over the serialized block body. The body's field order
 * is fixed by BlockBody, so the address is stable across runs.
 *
 * 16 hex chars = 64 bits: birthday-safe into billions of blocks, still short
 * enough to live in windows and clip pointers. Chosen once, before freezing —
 * widening later would orphan every tape.
 */
export const sha256: Address = (body) =>
  createHash('sha256').update(JSON.stringify(body)).digest('hex').slice(0, 16)
