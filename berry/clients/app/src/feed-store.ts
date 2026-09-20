import type { WireConversation, WireRecording, WireSession } from "../../../server/wire.ts"

/** Occurrences stay in their historical positions; entity state comes from the current projection. */
export const currentMessages = (messages: WireConversation["messages"], sessions: readonly WireSession[], recordings: readonly WireRecording[]): WireConversation["messages"] => {
  const running = new Map(sessions.map(session => [session.sessid, session]))
  const captured = new Map(recordings.map(recording => [recording.id, recording]))
  return messages.map(message => ({ ...message,
    ...(message.session === undefined ? {} : { session: running.get(message.session.sessid) ?? message.session }),
    ...(message.recording === undefined ? {} : { recording: captured.get(message.recording.id) ?? message.recording }),
  }))
}

/** What a client holds of one line, read by the server's window law: a tail first, older pages joined at the
 * front as the person scrolls up, the messages since the newest held joined at the end as the machine speaks.
 * One store for every feed a line can grow long, the chat, a session's transcript, whatever reads the record by
 * pages, so the record stays the single source and the client keeps only a window onto it. */
export type Feed = Readonly<{
  head: string
  settled?: readonly string[]
  messages: WireConversation["messages"]
  addresses: readonly string[]
  /** The cursor for the page of older messages; absent once the origin is held. */
  older?: string
}>

/** How many messages one page carries: a screenful and a little beyond, never the line whole. */
export const PAGE = 50

/** The window a client asks for next: the tail on a first look, the messages since the newest held afterwards. */
export const nextWindow = (held: Feed | undefined): Readonly<{ limit: number } | { since: string }> => {
  const newest = held?.messages.at(-1)?.id
  return newest === undefined ? { limit: PAGE } : { since: newest }
}

/** A page joined to what is held. A tail, or a page marked stale, replaces everything: the line the client
 * remembered is not the one it reads. An older page goes in front and carries the next older cursor; a newer
 * page goes at the end, the message it was read since replaced by its rereading, the head moved to the page's. */
export const joinFeed = (held: Feed | undefined, page: WireConversation, mode: "tail" | "older" | "newer"): Feed => {
  const settled = page.settled ?? []
  const fresh: Feed = { head: page.head, settled, messages: page.messages, addresses: page.addresses, ...(page.older === undefined ? {} : { older: page.older }) }
  if (held === undefined || mode === "tail" || page.stale === true) return fresh
  const reread = new Set(page.messages.map(message => message.id))
  const kept = held.messages.filter(message => !reread.has(message.id))
  const addresses = [...new Set([...held.addresses, ...page.addresses])]
  return mode === "older"
    ? { head: held.head, settled: held.settled ?? [], messages: [...page.messages, ...kept], addresses, ...(page.older === undefined ? {} : { older: page.older }) }
    : { head: page.head, settled, messages: [...kept, ...page.messages], addresses, ...(held.older === undefined ? {} : { older: held.older }) }
}
