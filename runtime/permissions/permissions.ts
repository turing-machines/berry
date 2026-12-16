import {capture} from '../memory/value.ts'

// A refusal of delegated authority is distinguishable from failure after dispatch.
export class PermissionDenied extends Error {
  readonly reason = 'PERMISSION_DENIED'
}

export class Permissions {
  readonly bindings: readonly string[]

  constructor(bindings: readonly string[], byteLimit: number) {
    const value = capture(bindings, byteLimit)
    if (!Array.isArray(value) || value.some(id => typeof id !== 'string' || !id)) throw new Error('Invalid permissions')
    // Delegation grants membership. Enumeration order and repeated names grant nothing extra.
    this.bindings = Object.freeze([...new Set(value)].sort())
    Object.freeze(this)
  }

  check(binding: string): void {
    // Supplied by the trusted embedding caller. Merely resolving a binding does
    // not grant permission to invoke it.
    if (!this.bindings.includes(binding)) throw new PermissionDenied('Invocation is not permitted by the current grant. Ask the caller to grant the required binding before invoking it.')
  }

  delegate(bindings: readonly string[] | undefined, byteLimit: number): Permissions {
    if (bindings === undefined) return this
    const child = new Permissions(bindings, byteLimit)
    for (const binding of child.bindings) this.check(binding)
    return child
  }

  // Monotonic revocation: subtracting binding IDs can never widen authority.
  without(denied: readonly string[] | undefined, byteLimit: number): Permissions {
    if (!denied?.length) return this
    const blocked = new Set(denied)
    const remaining = this.bindings.filter(id => !blocked.has(id))
    return remaining.length === this.bindings.length ? this : new Permissions(remaining, byteLimit)
  }
}
