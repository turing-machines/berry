export interface Storage {
  read(key: string): Promise<string | null>
  write(key: string, value: string): Promise<void>
  keys?(): Promise<readonly string[]>
}

/** Adopt an endpoint-scoped preference once. The machine identity owns new keys. */
export async function readClientState(storage: Storage, key: string, origin: string): Promise<string | null> {
  const current = await storage.read(key)
  if (current !== null) return current
  const sources = new Set([`${origin}/${key}`])
  for (const saved of await storage.keys?.() ?? []) {
    if (!saved.endsWith('/' + key)) continue
    const endpoint = saved.slice(0, -key.length - 1)
    try {if (new URL(endpoint).origin === endpoint) sources.add(saved)} catch { /* Not an endpoint-scoped preference. */ }
  }
  const values = new Set<string>()
  for (const source of sources) {
    const value = await storage.read(source)
    if (value !== null) values.add(value)
  }
  if (values.size > 1) throw new Error('Conflicting saved client data exists for earlier machine addresses. Original values were retained; no draft or preference was overwritten.')
  const value = values.values().next().value
  if (value === undefined) return null
  const accepted = await storage.read(key)
  if (accepted !== null) return accepted
  await storage.write(key, value)
  return value
}
