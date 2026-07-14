// The panic path — result.ts's other half (CANON
// §9): an InvariantError is thrown ONLY for an impossible
// state, a composition bug (→ Rust panic!), never for an expected
// failure — that is a Result. The name on the error is the contract:
// a caller catching InvariantError is catching a bug, and should not.
export class InvariantError extends Error {
    constructor(message: any) {
        super(message);
        this.name = 'InvariantError';
    }
}

// Throw an InvariantError if a supposed-impossible condition is false.
export function invariant(condition: any, message: any) {
    if (!condition) throw new InvariantError(message);
}
