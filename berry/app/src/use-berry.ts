import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Platform } from "react-native"

import { BerryApi, type Activity, type JsonValue, type RecordPage, type SendAttachment, type UploadAnswer } from "./api"
import { subscribeNotices } from "./notices"
import { buildFeed, type FeedItem } from "./feed"
import type { StagedAttachment } from "./attachments"
import { CARD_STATEMENT } from "./card-spec"
import { SCREEN_STATEMENT, type ScreenReport } from "./screen"

/**
 * The one stateful seam between the machine and the view. The machine is
 * the SSOT: the page and activity mirror it, re-read on every settlement
 * notice; only the surface's own echoes — the streaming transient, the
 * optimistic pending sends, the dismissible notice — are glass-local.
 * Without EventSource the seam degrades to polling; the truth source
 * never changes.
 */
const MACHINE_IDLE: Activity = { busy: false, phase: "idle", text: "", reasoningTokens: 0, callTokens: 0, usage: null, fault: null, retryDelayMs: null }

/** §10.8: the glass's own statement — composed beside the renderers it
 * promises (screen.tsx owns the screen half), so promise and switch
 * cannot drift. */
const GLASS_STATEMENT = `berry glass (${Platform.OS}): renders the record as a chat feed with tool cards and head chips; images inline; ${
  Platform.OS === "web" ? "video and audio play in place" : "video and audio open externally"
}; files and closure bundles as tiles; ${SCREEN_STATEMENT}; ${CARD_STATEMENT}`

export type PendingInput = Readonly<{ id: string; text: string; attachments: readonly StagedAttachment[] }>

const revokePreview = (url: string | undefined): void => {
  if (url === undefined) return
  const scope = globalThis as { URL?: { revokeObjectURL?: (url: string) => void } }
  if (typeof scope.URL?.revokeObjectURL === "function") scope.URL.revokeObjectURL(url)
}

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
  const refreshSeq = useRef(0)

  const refresh = useCallback(async () => {
    // Only the newest refresh may land: two in-flight reads can resolve
    // out of order and a stale page would regress the feed until the
    // next notice.
    const seq = (refreshSeq.current += 1)
    try {
      const [nextPage, nextActivity] = await Promise.all([api.record(head), api.activity(head)])
      if (!alive.current || seq !== refreshSeq.current) return
      setPage(nextPage)
      setActivity(nextActivity)
      setTransient(nextActivity.text)
      setOnline(true)
      // a pending input retires once its block landed on the record — its
      // local previews retire with it, the record serves the bytes now
      setPending((prior) => {
        const kept = prior.filter(({ id }) => nextPage.referenced[id] === undefined)
        if (kept.length !== prior.length) {
          for (const dropped of prior) {
            if (nextPage.referenced[dropped.id] === undefined) continue
            for (const attachment of dropped.attachments) revokePreview(attachment.previewUrl)
          }
        }
        return kept
      })
    } catch {
      if (alive.current && seq === refreshSeq.current) setOnline(false)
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
    async (text: string, attachments: readonly StagedAttachment[] = []): Promise<boolean> => {
      const trimmed = text.trim()
      const staged = attachments.filter((item) => item.status === "ready" && item.blob !== undefined)
      if (trimmed === "" && staged.length === 0) return false
      const wire: readonly SendAttachment[] = staged.map((item) => ({
        blob: item.blob as string,
        mediaType: item.mediaType,
        size: item.size,
        ...(item.name === "" ? {} : { name: item.name }),
      }))
      try {
        const { block } = await api.send(head, {
          ...(trimmed === "" ? {} : { text: trimmed }),
          ...(wire.length === 0 ? {} : { attachments: wire }),
        })
        setPending((prior) => [...prior, { id: block, text: trimmed, attachments: staged }])
        void refresh()
        return true
      } catch (cause) {
        setNotice(cause instanceof Error ? cause.message : String(cause))
        return false
      }
    },
    [api, head, refresh],
  )

  // §10.8: announce whenever the connection stands — the register
  // forgets on restart and the re-announce re-arms it; the same
  // statement from every head's instance overwrites one key. A
  // refused announce is stated, never swallowed (§14.10).
  useEffect(() => {
    if (!online) return
    void api.announce("glass", GLASS_STATEMENT).catch((cause: unknown) => {
      setNotice(cause instanceof Error ? cause.message : String(cause))
    })
  }, [online, api])

  // §12.2: a screen's report — or the frame's report of its death —
  // returns as this head's input; the frame wraps, this seam addresses.
  // The frame is the source and dedupes there (§7.8, screen.tsx) —
  // one guard covering feed, dock and viewer; this seam only
  // addresses the head.
  const act = useCallback(
    async (screen: string, report: ScreenReport): Promise<void> => {
      try {
        await api.act(head, screen, report)
        void refresh()
      } catch (cause) {
        setNotice(cause instanceof Error ? cause.message : String(cause))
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
      setStopping(false)
    }
  }, [api, head])

  // The stop is done when the machine says so (§10.7): the button keeps
  // its stopping state until the register reports the head no longer
  // busy — a spinner that resets on the request's ack claims a stop the
  // machine has not yet performed.
  const busy = activity.busy
  useEffect(() => {
    if (!busy) setStopping(false)
  }, [busy])

  // §5.9: attachment bytes land blob-first and stay unreferenced until a
  // send references them — the upload is idempotent and safe to retry.
  const upload = useCallback((bytes: ArrayBuffer, mediaType: string): Promise<UploadAnswer> => api.uploadBlob(bytes, mediaType), [api])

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
    act,
    stop,
    stopping,
    upload,
    bytesUrl: useCallback((block: string) => api.bytesUrl(block), [api]),
    screenUrl: useCallback((block: string) => api.screenUrl(block), [api]),
    closureUrl: useCallback((roots: readonly string[]) => api.closureUrl(roots), [api]),
  }
}
