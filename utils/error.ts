export type ErrorDiagnostic = Readonly<{
  name: string
  message: string
  code?: string | number
  cause?: ErrorDiagnostic
}>

// Error messages are public diagnostics at this boundary. Owners must sanitize
// external errors first; never serialize SDK objects, stacks, headers or bodies.
export function errorDiagnostic(error: unknown): ErrorDiagnostic {
  const seen = new Set<unknown>()
  const read = (value: unknown, depth: number): ErrorDiagnostic => {
    if (depth === 4) return { name: 'Error', message: 'Further causes omitted' }
    if (seen.has(value)) return { name: 'Error', message: 'Circular cause omitted' }
    // A malformed Error subclass must not break settlement of the original call.
    try {
      if (!(value instanceof Error)) return { name: 'ThrownValue', message:
        typeof value === 'string' ? value.slice(0, 2048) : `Thrown non-Error value (${value === null ? 'null' : typeof value})` }
      seen.add(value)
      const code = 'code' in value ? value.code : undefined
      return {
        name: typeof value.name === 'string' ? value.name.slice(0, 128) : 'Error',
        message: typeof value.message === 'string' ? value.message.slice(0, 2048) : 'Missing error message',
        ...(typeof code === 'string' ? { code: code.slice(0, 128) }
          : typeof code === 'number' && Number.isFinite(code) ? { code } : {}),
        ...(value.cause === undefined ? {} : { cause: read(value.cause, depth + 1) }),
      }
    } catch { return { name: 'Error', message: 'Error diagnostic could not be read' } }
  }
  return read(error, 0)
}
