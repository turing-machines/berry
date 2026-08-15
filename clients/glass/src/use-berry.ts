import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Platform } from "react-native"

import { BerryApi, type Activity, type JsonValue, type RecordPage, type SendAttachment, type UploadAnswer } from "../../packages/protocol/api"
import { subscribeNotices } from "./notices"
import { buildFeed, type FeedItem } from "./feed"
import type { StagedAttachment } from "./entry"
import { CARD_STATEMENT } from "./card-spec"
import { PAGE_STATEMENT, type PageReport } from "./page"

/**
 * The one stateful seam between the machine and the view. The machine is
 * the SSOT: the page re-reads on settlement while activity rides its
 * complete state notices — pending input included: the served queue (§7.4) is the truth
 * of what is accepted and not yet landed, so no optimistic mirror exists
 * to drift (one once lost the user's words on reload and spun forever
 * after a cancel). Only the surface's own echoes — the streaming
 * transient, the dismissible notice — are glass-local. There is no
 * polling road: the notice wire is WebSocket on every platform, and a
 * torn wire re-reads on reconnect; the truth source never changes.
 */
const MACHINE_IDLE: Activity = { busy: false, phase: "idle", text: "", reasoningTokens: 0, callTokens: 0, usage: null, fault: null, retryDelayMs: null }

/** §10.8: the glass's own statement — composed beside the renderers it
 * promises (page.tsx owns the page half), so promise and switch
 * cannot drift. The machine CAPS a statement at 2048 chars and slices
 * silently — this one must stay under, or its tail (the card
 * vocabulary) would vanish from the model's ANNOUNCEMENTS unstated
 * (composed today: ~1.8k). */
const GLASS_STATEMENT = `berry glass (${Platform.OS}): renders the record as a chat feed with tool cards and head chips; images inline; ${
  Platform.OS === "web" ? "video and audio play in place" : "video and audio open externally"
}; files and closure bundles as tiles; a surface/<name> store key raises that block's face beside the chat, and a slot value {"process": "proc:…"} shows that process's live view there for exactly its lifetime (a dead process reads "ended"); published live views (embed, cast and attach roads) render beside the chat; ${PAGE_STATEMENT}; ${CARD_STATEMENT}`

export const useBerry = (serverUrl: string, head = "main") => {
  const api = useMemo(() => new BerryApi(serverUrl), [serverUrl])
  const [page, setPage] = useState<RecordPage>()
  const [online, setOnline] = useState(false)
  const [activity, setActivity] = useState<Activity>(MACHINE_IDLE)
  const [transient, setTransient] = useState("")
  const [notice, setNotice] = useState<string>()
  const [stopping, setStopping] = useState(false)
  const alive = useRef(true)
  const refreshSeq = useRef(0)

  const refresh = useCallback(async (withActivity = true) => {
    // Only the newest refresh may land: two in-flight reads can resolve
    // out of order and a stale page would regress the feed until the
    // next notice.
    const seq = (refreshSeq.current += 1)
    try {
      const [nextPage, nextActivity] = await Promise.all([api.record(head), withActivity ? api.activity(head) : Promise.resolve(undefined)])
      if (!alive.current || seq !== refreshSeq.current) return
      setPage(nextPage)
      if (nextActivity !== undefined) {
        setActivity(nextActivity)
        setTransient(nextActivity.text)
      }
      setOnline(true)
    } catch {
      if (alive.current && seq === refreshSeq.current) setOnline(false)
    }
  }, [api, head])

  useEffect(() => {
    alive.current = true
    void refresh()
    let connected = false
    let missedNotices = false
    const unsubscribe = subscribeNotices(serverUrl, {
      state: (ok) => {
        if (!alive.current) return
        setOnline(ok)
        if (!ok) {
          if (connected) missedNotices = true
          return
        }
        if (missedNotices) void refresh()
        connected = true
        missedNotices = false
      },
      notice: (event) => {
        // A headless notice (`graph`) is other cursors' business.
        if (!alive.current || !("head" in event) || event.head !== head) return
        setOnline(true) // receiving a notice proves the shared stream stands
        switch (event.kind) {
          case "delta":
            setTransient((text) => text + event.text)
            return
          case "settled":
            setTransient("")
            void refresh(false)
            return
          case "queue":
            // §7.7/§10.6: the queue moved without a settlement — an
            // interrupt's flush, another glass's send, a landed
            // teaching. Re-read; never mirror: a stale count once aged
            // ten minutes over an idle machine and read as a block.
            void refresh(false)
            return
          case "state":
            // §10.7: the notice restates the register whole — the glass
            // replaces, never merges, so no sign of life can go stale.
            setActivity((current) => ({ ...event.state, text: current.text }))
            if (event.state.phase === "idle") {
              setTransient("")
            }
            return
          case "fault":
            setTransient("")
            setNotice(`${event.fault.code}`)
            return
        }
      },
    })
    return () => {
      alive.current = false
      unsubscribe()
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
        // The door's ack is the accept; the refresh reads the served
        // queue back — the machine, not the glass, says what is pending.
        await api.send(head, {
          ...(trimmed === "" ? {} : { text: trimmed }),
          ...(wire.length === 0 ? {} : { attachments: wire }),
        })
        void refresh(false)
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

  // §12.2: a page's report — or the frame's report of its death —
  // returns as this head's input; the frame wraps, this seam addresses.
  // The frame is the source and dedupes there (§7.8, page.tsx) —
  // one guard covering feed, dock and viewer; this seam only
  // addresses the head.
  const act = useCallback(
    async (pageBlock: string, report: PageReport): Promise<void> => {
      try {
        await api.act(head, pageBlock, report)
        void refresh(false)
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
    /** docs/LIVE.md: the door's deterministic run gesture — the shell
     * births a sub-agent head with no model pass; this head spawns. */
    run: (input: Parameters<BerryApi["run"]>[1]) => api.run(head, input),
    /** docs/LIVE.md: the door's deterministic close gesture — the one
     * close mechanism; the closure delivers to the spawner. */
    closeHead: (target: string) => api.close(target),
    busy: activity.busy,
    closed: page?.status === "closed",
    transient,
    notice,
    dismissNotice: useCallback(() => setNotice(undefined), []),
    items,
    send,
    act,
    stop,
    stopping,
    upload,
    bytesUrl: useCallback((block: string) => api.bytesUrl(block), [api]),
    pageUrl: useCallback((block: string) => api.pageUrl(block), [api]),
    pageSourceUrl: useCallback((block: string) => api.pageSourceUrl(block), [api]),
    closureUrl: useCallback((roots: readonly string[]) => api.closureUrl(roots), [api]),
    // §10.6: the export's gauge — the measure the glass states before
    // any download starts, so the cost of a root is never a surprise.
    closureMeasure: useCallback((roots: readonly string[]) => api.closureMeasure(roots), [api]),
  }
}
