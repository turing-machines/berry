const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/

export function isUUID(value: unknown): value is string {
  return typeof value === 'string' && uuid.test(value)
}
