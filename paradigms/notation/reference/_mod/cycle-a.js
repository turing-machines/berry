import { fromB, readBAtTopLevel } from './cycle-b.js'

/**
 * A ↔ B: a genuine import cycle. ESM handles it by HOISTING declarations
 * and linking bindings before evaluation — so a FUNCTION declared here is
 * callable from B even while A is still evaluating.
 *
 * What breaks: reading a `const` from the other module at TOP LEVEL, before
 * that module has evaluated. The binding exists but is in its temporal dead
 * zone, and you get a ReferenceError — the failure mode people describe as
 * "circular import gives me undefined" (that is CommonJS; ESM at least
 * fails loudly instead of silently handing you a half-built object).
 */
export function fromA() {
  return 'A'
}

export const A_CONST = 'A_CONST'

export const both = () => `${fromA()} + ${fromB()}`

/** B captured what it could see at its own top level — proof of the order. */
export const whatBSawAtTopLevel = readBAtTopLevel
