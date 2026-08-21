/**
 * THE ONE COALESCED TEXT STORE for the client's local memory (ui-state,
 * drafts): a guarded localStorage — a platform without it keeps the
 * session only, same reader, same writer — plus a debounced writer, so
 * a drag or a keystroke burst emitting dozens of states costs one
 * write. The mechanism was once rendered twice and the two delays had
 * already drifted apart; the pace lives here, once.
 */

type TextStore = Readonly<{ read: () => string | null; write: (text: string) => void }>

const textStore = (key: string): TextStore => {
  const scope = globalThis as { localStorage?: { getItem: (key: string) => string | null; setItem: (key: string, value: string) => void } }
  const local = scope.localStorage
  if (local !== undefined) {
    return {
      read: () => {
        try {
          return local.getItem(key)
        } catch {
          return null
        }
      },
      write: (text) => {
        try {
          local.setItem(key, text)
        } catch {
          // a full or forbidden storage loses persistence, never the surface
        }
      },
    }
  }
  let held: string | null = null
  return {
    read: () => held,
    write: (text) => {
      held = text
    },
  }
}

/** One settle covers a keystroke burst and a drag alike. */
const SAVE_DELAY_MS = 300

export type CoalescedStore<T> = Readonly<{
  /** The standing value: the latest unsaved save, else the decoded storage. */
  held: () => T
  /** Replace the standing value; ONE write commits after the settle. */
  save: (value: T) => void
  /** Replace the standing value and write NOW — for a bind that must
   * not lose a race to a reload. */
  flush: (value: T) => void
}>

export const coalescedStore = <T>(key: string, decode: (text: string | null) => T, encode: (value: T) => string): CoalescedStore<T> => {
  const store = textStore(key)
  let pending: ReturnType<typeof setTimeout> | undefined
  let latest: T | undefined
  const held = (): T => latest ?? decode(store.read())
  return {
    held,
    save: (value) => {
      latest = value
      if (pending !== undefined) return
      pending = setTimeout(() => {
        pending = undefined
        if (latest !== undefined) store.write(encode(latest))
      }, SAVE_DELAY_MS)
    },
    flush: (value) => {
      latest = value
      store.write(encode(value))
    },
  }
}
