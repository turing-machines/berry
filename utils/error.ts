export type ErrorDiagnostic = Readonly<{
  name: string
  message: string
  code?: string | number
  stack?: string
  cause?: ErrorDiagnostic
  errors?: readonly ErrorDiagnostic[]
}>

// Error messages are public diagnostics at this boundary. Owners must sanitize
// external errors first; never serialize SDK objects, stacks, headers or bodies.
// A stack projection may supply approved code locations, never the raw stack.
export function errorDiagnostic(error: unknown, stack?: (error: Error) => string | undefined): ErrorDiagnostic {
  const seen = new Set<unknown>()
  let remaining = 32
  const read = (value: unknown, depth: number): ErrorDiagnostic => {
    if (depth === 4 || remaining-- <= 0) return { name: 'Error', message: 'Further causes omitted' }
    if (seen.has(value)) return { name: 'Error', message: 'Circular cause omitted' }
    // A malformed Error subclass must not break settlement of the original call.
    try {
      if (!(value instanceof Error)) return { name: 'ThrownValue', message:
        typeof value === 'string' ? value.slice(0, 2048) : `Thrown non-Error value (${value === null ? 'null' : typeof value})` }
      seen.add(value)
      const code = 'code' in value ? value.code : undefined
      const location = stack?.(value)
      // Disposal can fail while unwinding the original operation. Node's test
      // worker serializes the exception, so its prototype need not survive.
      const children = value.name === 'SuppressedError' && 'suppressed' in value && 'error' in value
        ? [value.suppressed, value.error] : value instanceof AggregateError ? value.errors : undefined
      const rawName = typeof value.name === 'string' && value.name !== 'Error' ? value.name
        : typeof value.constructor?.name === 'string' && value.constructor.name ? value.constructor.name : 'Error'
      return {
        name: rawName.slice(0, 128),
        message: typeof value.message === 'string' ? value.message.slice(0, 2048) : 'Missing error message',
        ...(typeof code === 'string' ? { code: code.slice(0, 128) }
          : typeof code === 'number' && Number.isFinite(code) ? { code } : {}),
        ...(location ? {stack: location} : {}),
        ...(value.cause === undefined ? {} : { cause: read(value.cause, depth + 1) }),
        ...(Array.isArray(children) && children.length
          ? {errors: children.slice(0, 8).map(error => read(error, depth + 1))} : {}),
      }
    } catch { return { name: 'Error', message: 'Error diagnostic could not be read' } }
  }
  return read(error, 0)
}

// String-only boundaries retain the same bounded diagnostic, including codes
// and causes. They do not invent another exception traversal or inspect payloads.
export function errorText(error: unknown): string {
  const format = (value: ErrorDiagnostic): string => `${value.name}: ${value.message}`
    + (value.code === undefined ? '' : ` (${value.code})`)
    + (value.cause ? `; caused by ${format(value.cause)}` : '')
    + (value.errors?.length ? ` [${value.errors.map(format).join('; ')}]` : '')
  return format(errorDiagnostic(error))
}
