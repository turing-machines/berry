import type { MediaSessionClient, MediaSessionState } from "./media-session-client.ts"

export type HeldMediaSession = Readonly<{
  client: MediaSessionClient
  /** The machine the session runs on: the base its socket was dialed from. */
  server: string
  phase: "connecting" | "active"
  muted: boolean
  /** When the session became active, the clock the row counts from; absent while it is set up. */
  began?: number
}>
export type MediaSessionSnapshot = Readonly<{ session?: HeldMediaSession; error?: string }>
/** What a session says of itself where the client is not: the desktop's floating bar mirrors this through the shell. */
export type MediaSessionMirror = Readonly<{ kind: "call" | "recording"; title: string; connectingWords: string; stopLabel: string; phase: "connecting" | "active"; muted: boolean; began?: number }>
export const mirrorOf = (snapshot: MediaSessionSnapshot): MediaSessionMirror | null => {
  const session = snapshot.session
  if (session === undefined) return null
  const { kind, title, connectingWords, stopLabel } = session.client
  return { kind, title, connectingWords, stopLabel, phase: session.phase, muted: session.muted, ...(session.began === undefined ? {} : { began: session.began }) }
}

/** The one media session the app holds, a call's or a recording's. It belongs to the app, not to the screen that
 * began it: screens mount and unmount, the window hides behind the tray, and the session lasts until its own stop or
 * the machine's end (desktop 2026-09-17: a recording ended when the person opened Settings, since the chat header
 * held it). One at a time: beginning another ends the one held. The ending's words stay for the row to show. */
export class MediaSessionStore {
  #snapshot: MediaSessionSnapshot = {}
  #current: MediaSessionClient | undefined
  readonly #listeners = new Set<() => void>()
  readonly #now: () => number

  constructor(now: () => number = Date.now) { this.#now = now }

  readonly snapshot = (): MediaSessionSnapshot => this.#snapshot
  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }

  /** Begin a session: the maker builds the client around the road it reports its state through. */
  open(server: string, make: (changed: (state: MediaSessionState) => void) => MediaSessionClient): void {
    this.#current?.close()
    let client: MediaSessionClient | undefined
    let latest: MediaSessionState = { phase: "connecting" }
    const changed = (state: MediaSessionState): void => {
      // The client speaks inside its own constructor; what it said then is applied once it stands.
      if (client === undefined) { latest = state; return }
      this.#apply(client, server, state)
    }
    client = make(changed)
    this.#current = client
    this.#apply(client, server, latest)
  }

  close(): void { this.#current?.close() }

  mute(muted: boolean): void {
    const session = this.#snapshot.session
    if (this.#current === undefined || session === undefined) return
    this.#current.mute(muted)
    this.#change({ session: { ...session, muted } })
  }

  #apply(client: MediaSessionClient, server: string, state: MediaSessionState): void {
    if (client !== this.#current) return
    if (state.phase === "ended") {
      this.#current = undefined
      this.#change(state.error === undefined ? {} : { error: state.error })
      return
    }
    const held = this.#snapshot.session
    const began = state.phase === "active" ? held?.began ?? this.#now() : undefined
    this.#change({ session: { client, server, phase: state.phase, muted: held?.muted ?? false, ...(began === undefined ? {} : { began }) } })
  }

  #change(next: MediaSessionSnapshot): void {
    this.#snapshot = next
    for (const listener of this.#listeners) listener()
  }
}

/** The app's one holder: every controls row reads and drives the same session. */
export const mediaSessions = new MediaSessionStore()
