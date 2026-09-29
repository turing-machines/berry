export function validateBase64(value: unknown, path = 'raw'): asserts value is string {
  if (typeof value !== 'string' || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)
    || value.endsWith('==') && !/[AQgw]==$/.test(value)
    || !value.endsWith('==') && value.endsWith('=') && !/[AEIMQUYcgkosw048]=$/.test(value)) {
    throw new Error(`Invalid base64 media at ${path}: expected canonical base64`)
  }
}
