import { useEffect, useRef } from "react"
import type { NoticesPage, WireNotice } from "../../../server/wire.ts"
import { attentive, subscribeAttention } from "./attention"
import { notifier, type NoticeOpen } from "./notify"

export type NoticeSource = Readonly<{ head: string; notices(since?: string): Promise<NoticesPage> }>

/** The notices a page adds to what this client already surfaced: pure, so it can be witnessed. */
export const unseen = (page: NoticesPage, shown: ReadonlySet<string>): readonly WireNotice[] => page.notices.filter(notice => !shown.has(notice.id))

/** One decision for every client: a reply that lands while the person is not looking is surfaced through the
 * platform notifier; a reply that lands while they look is simply the feed. The head last seen with the person
 * present is the client's only memory, kept per machine by the caller. */
export const useNotices = ({ machine, enabled, seen, onSeen, onOpen }: Readonly<{
  machine: NoticeSource
  enabled: boolean
  /** The head this client last saw while attentive, or undefined on a first visit. */
  seen: string | undefined
  onSeen(head: string): void
  onOpen: NoticeOpen
}>): void => {
  const shown = useRef(new Map<string, () => void>())
  const latest = useRef({ head: machine.head, seen, onSeen })
  latest.current = { head: machine.head, seen, onSeen }

  useEffect(() => notifier.onOpen(onOpen), [onOpen])

  // Back in view: the feed is the record; what was surfaced is dismissed and the head is seen.
  useEffect(() => subscribeAttention(present => {
    if (!present) return
    for (const dismiss of shown.current.values()) dismiss()
    shown.current.clear()
    notifier.clear()
    const { head, seen: held, onSeen: mark } = latest.current
    if (head !== "" && held !== head) mark(head)
  }), [])

  useEffect(() => {
    const head = machine.head
    if (head === "" || seen === head) return
    // A first visit, a present person, a silenced client or a browser without permission: the head is seen and nothing is surfaced.
    if (seen === undefined || attentive() || !enabled || notifier.permission() !== "granted") { onSeen(head); return }
    let cancelled = false
    void machine.notices(seen).then(page => {
      if (cancelled) return
      for (const notice of unseen(page, new Set(shown.current.keys()))) shown.current.set(notice.id, notifier.show(notice, onOpen))
      onSeen(page.head)
    }).catch(() => undefined)
    return () => { cancelled = true }
  }, [machine, machine.head, enabled, seen, onSeen, onOpen])
}
