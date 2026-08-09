import { useCallback, useEffect, useMemo, useRef, useState } from "react"

import { BerryApi, subscribeNotices, type Activity, type RecordPage } from "./api"
import { buildFeed, type FeedItem } from "./feed"

/**
 * The one stateful seam between the machine and the view. The machine is
 * the SSOT: the page and activity mirror it, re-read on every settlement
 * notice; only the surface's own echoes — the streaming transient, the
 * optimistic pending sends, the dismissible notice — are glass-local.
 * Without EventSource the seam degrades to polling; the truth source
 * never changes.
 */
const MACHINE_IDLE: Activity = { busy: false, phase: "idle", text: "", reasoningVolume: 0 }

export type PendingInput = Readonly<{ id: string; text: string }>

export const useBerry = (serverUrl: string, head = "main") => {
  const api = useMemo(() => new BerryApi(serverUrl), [serverUrl])
  const [page, setPage] = useState<RecordPage>()
  const [online, setOnline] = useState(false)
  const [activity, setActivity] = useState<Activity>(MACHINE_IDLE)
  const [transient, setTransient] = useState("")
  const [notice, setNotice] = useState<string>()
  const [pending, setPending] = useState<readonly PendingInput[]>([])
  const [stopping, setStopping] = useState(false)
  const alive = useRef(true)

  const refresh = useCallback(async () => {
    try {
      const [nextPage, nextActivity] = await Promise.all([api.record(head), api.activity(head)])
      if (!alive.current) return
      setPage(nextPage)
      setActivity(nextActivity)
      setTransient(nextActivity.text)
      setOnline(true)
      // a pending input retires once its block landed on the record
      setPending((prior) => prior.filter(({ id }) => nextPage.referenced[id] === undefined))
    } catch {
      if (alive.current) setOnline(false)
    }
  }, [api, head])

  useEffect(() => {
    alive.current = true
    void refresh()
    const unsubscribe = subscribeNotices(serverUrl, {
      state: (ok) => {
        if (!alive.current) return
        setOnline(ok)
        if (ok) void refresh()
      },
      notice: (event) => {
        if (!alive.current || event.head !== head) return
        if (event.kind === "delta") setTransient((text) => text + event.text)
        else if (event.kind === "settled") {
          setTransient("")
          void refresh()
        } else if (event.kind === "status") {
          setActivity((current) => ({ ...current, busy: event.phase !== "idle", phase: event.phase }))
          if (event.phase === "idle") {
            setTransient("")
            void refresh()
          }
        } else if (event.kind === "fault") {
          setTransient("")
          setNotice(`${event.fault.code}`)
          void refresh()
        }
      },
    })
    const poll = unsubscribe === undefined ? setInterval(() => void refresh(), 2000) : undefined
    return () => {
      alive.current = false
      unsubscribe?.()
      if (poll !== undefined) clearInterval(poll)
    }
  }, [serverUrl, head, refresh])

  const send = useCallback(
    async (text: string): Promise<boolean> => {
      const trimmed = text.trim()
      if (trimmed === "") return false
      try {
        const { block } = await api.send(head, trimmed)
        setPending((prior) => [...prior, { id: block, text: trimmed }])
        void refresh()
        return true
      } catch (cause) {
        setNotice(cause instanceof Error ? cause.message : String(cause))
        return false
      }
    },
    [api, head, refresh],
  )

  const stop = useCallback(async () => {
    setStopping(true)
    try {
      await api.interrupt(head)
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setStopping(false)
    }
  }, [api, head])

  // §5.6: an installed closure lands inert — the feed rightly shows
  // nothing, so the door's answer is the one visible trace. A refusal
  // surfaces its fault code; the glass never swallows a refused claim.
  const install = useCallback(
    async (bytes: ArrayBuffer) => {
      try {
        const { roots } = await api.installBundle(bytes)
        setNotice(`bundle landed · ${roots.join(" ")}`)
      } catch (cause) {
        setNotice(cause instanceof Error ? cause.message : String(cause))
      }
    },
    [api],
  )

  const items: readonly FeedItem[] = useMemo(() => (page === undefined ? [] : buildFeed(page)), [page])

  return {
    head,
    page,
    online,
    activity,
    busy: activity.busy,
    closed: page?.status === "closed",
    transient,
    notice,
    dismissNotice: useCallback(() => setNotice(undefined), []),
    items,
    pending,
    send,
    stop,
    stopping,
    install,
    closureUrl: useCallback((root: string) => api.closureUrl(root), [api]),
  }
}
