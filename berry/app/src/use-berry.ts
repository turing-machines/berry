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
const MACHINE_IDLE: Activity = { busy: false, phase: "idle", text: "", reasoningVolume: 0, callBytes: 0, fault: null, retryDelayMs: null }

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
        switch (event.kind) {
          case "delta":
            setTransient((text) => text + event.text)
            return
          case "settled":
            setTransient("")
            void refresh()
            return
          case "state":
            // §10.7: the notice restates the register whole — the glass
            // replaces, never merges, so no sign of life can go stale.
            setActivity((current) => ({ ...event.state, text: current.text }))
            if (event.state.phase === "idle") {
              setTransient("")
              void refresh()
            }
            return
          case "fault":
            setTransient("")
            setNotice(`${event.fault.code}`)
            void refresh()
            return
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

  // §5.6/§7.1: installing through this surface aims at the head it
  // fronts — the content lands inert and the arrival enqueues as a
  // notice, so the feed shows the machine seeing it. A refusal
  // surfaces its fault code; the glass never swallows a refused claim.
  const install = useCallback(
    async (bytes: ArrayBuffer) => {
      try {
        const { roots, delivered } = await api.installBundle(bytes, head)
        setNotice(`bundle landed${delivered ? ` · delivered to ${head}` : ""} · ${roots.join(" ")}`)
        await refresh()
      } catch (cause) {
        setNotice(cause instanceof Error ? cause.message : String(cause))
      }
    },
    [api, head, refresh],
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
