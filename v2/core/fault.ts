import type { JsonValue } from './codec.ts'

export type Fault = Readonly<{
  code: string
  detail?: JsonValue
}>

export class BerryError extends Error {
  readonly fault: Fault

  constructor(code: string, detail?: JsonValue) {
    super(code)
    this.name = 'BerryError'
    this.fault = detail === undefined ? { code } : { code, detail }
  }
}

export class IndeterminateError extends BerryError {
  constructor(code: string, detail?: JsonValue) {
    super(code, detail)
    this.name = 'IndeterminateError'
  }
}

export function fail(code: string, detail?: JsonValue): never {
  throw new BerryError(code, detail)
}

export function invariant(condition: unknown, code: string, detail?: JsonValue): asserts condition {
  if (!condition) fail(code, detail)
}
