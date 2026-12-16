export const encodedRun = /[A-Za-z0-9+/]+={0,2}/g
export const encodedRunShape = (run: string) => run.length >= 8192 && /[0-9]/.test(run) && /[a-z]/.test(run) && /[A-Z]/.test(run)
export function encodedRuns(text: string): readonly string[] {
  return (text.match(encodedRun) ?? []).filter(encodedRunShape)
}

export function encodeBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 8192) binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192))
  return btoa(binary)
}

// Size of already validated canonical base64, without decoding its payload.
export function base64Bytes(value: string): number {
  return value.length * 3 / 4 - (value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0)
}

export function validateBase64(value: unknown, path = 'raw'): asserts value is string {
  if (typeof value !== 'string' || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)
    || value.endsWith('==') && !/[AQgw]==$/.test(value)
    || !value.endsWith('==') && value.endsWith('=') && !/[AEIMQUYcgkosw048]=$/.test(value)) {
    throw new Error(`Invalid base64 media at ${path}: expected canonical base64`)
  }
}
