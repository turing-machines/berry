/**
 * THE GLASS'S OWN SETTINGS: what the user shapes about THIS surface — the
 * server address, the theme, the split fractions — survives a reload. No
 * machine truth lives here, and none of it travels: the record never
 * carries a claim about how one glass arranged its panes.
 *
 * One key, one JSON object, write-through merge. The reader is total and
 * charitable: a missing store, a foreign shape, a stale value — each
 * reads as "no setting", never a wedge — and every consumer still clamps
 * what it restores, because a remembered number is a wish, not a law. A
 * glass that cannot persist still works; its settings live for the
 * session.
 */
export type Settings = Readonly<{
  /** The machine's door this glass speaks to. */
  server?: string
  /** The theme the user chose; "system" follows the OS. */
  theme?: "system" | "light" | "dark"
  /** Split fractions the user dragged to, one per separator. */
  sidebar?: number
  dock?: number
}>

const KEY = "berry/settings"

type Store = Readonly<{ getItem(key: string): string | null; setItem(key: string, value: string): void }>

const store = (): Store | undefined => {
  try {
    return (globalThis as { localStorage?: Store }).localStorage
  } catch {
    // a context where even touching storage throws holds no settings
    return undefined
  }
}

export const settings = (): Settings => {
  try {
    const raw = store()?.getItem(KEY)
    if (raw === null || raw === undefined) return {}
    const parsed: unknown = JSON.parse(raw)
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Settings) : {}
  } catch {
    return {}
  }
}

/** Merge one change in and write the whole object back. */
export const remember = (patch: Settings): void => {
  try {
    store()?.setItem(KEY, JSON.stringify({ ...settings(), ...patch }))
  } catch {
    // nothing to do: the setting stands for this session and that is all
  }
}
