/** One live GET per exact machine address. Several mounted surfaces may
 * read the same head or graph page, especially under React's development
 * remount check; they share the wire read while it is in flight. This is
 * not a cache: the entry leaves as soon as the request settles. */
const pending = new Map<string, Promise<unknown>>()

export const sharedRead = async <T>(key: string, start: () => Promise<T>): Promise<T> => {
  const standing = pending.get(key)
  if (standing !== undefined) return standing as Promise<T>
  const request = start()
  pending.set(key, request)
  try {
    return await request
  } finally {
    if (pending.get(key) === request) pending.delete(key)
  }
}
