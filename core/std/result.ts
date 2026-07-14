// Errors are values — the Rust bridge's keystone (CANON §9): a fallible
// seam returns Result, and `throw` is reserved for invariant violations
// (bugs), exactly Rust's panic discipline. The shape is deliberately
// the one that transliterates: { ok: true, value } | { ok: false,
// error } → Result<T, E>; an error is a plain { code, detail } struct,
// never an Error instance (stack traces are exhaust, codes are the
// contract).
//
//   const parsed = parse(text);
//   if (!parsed.ok) return parsed;      // errors propagate by value
//   use(parsed.value);
export type Ok<T> = { ok: true; value: T };
export type Err<E> = { ok: false; error: E };
export type Result<T, E = any> = Ok<T> | Err<E>;

export const ok = <T>(value: T): Ok<T> => ({ ok: true, value });
export const err = <E>(error: E): Err<E> => ({ ok: false, error });
