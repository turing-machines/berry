import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Platform } from "react-native"

import { BerryApi, type Activity, type JsonValue, type RecordPage, type SendAttachment, type UploadAnswer } from "../../packages/protocol/api"
import { createInvalidationReader } from "../../packages/protocol/invalidation"
import { subscribeNotices } from "./notices"
import { buildFeed, transientVerdict, type FeedItem } from "./feed"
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
 * cannot drift. The machine CAPS a statement at the wire's
 * ANNOUNCE_STATEMENT_CAP and slices silently — this one must stay
 * under, or its tail (the card vocabulary) would vanish from the
 * model's ANNOUNCEMENTS unstated (composed today: ~1.8k). */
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
  const requestRefresh = useRef<(withActivity?: boolean) => void>(() => {})
  const settledTip = useRef<string | undefined>(undefined)

  useEffect(() => {
    settledTip.current = undefined
    let alive = true
    let activityRevision = 0

    // §10.6: invalidation is LEVEL-triggered. An earlier edge-based
    // refresh called /record again while the queue read was in flight;
    // sharedRead lawfully returned that same pre-settlement Promise, so
    // no post-commit GET occurred and a queued row stood for minutes.
    // Dirty remains set across the await and forces another read. The
    // settled notice only ORDERS reads (a pre-commit snapshot is
    // refused until it shows the announced tip); what the transient
    // does derives from the accepted page alone (transientVerdict) —
    // committed and transient are one ordered projection, never two
    // racing mirrors.
    let acceptedTip: string | undefined
    const reader = createInvalidationReader<Readonly<{ activity: boolean }>, Readonly<{
      page: RecordPage
      activity?: Activity
      activityAt: number
    }>>({
      merge: (older, newer) => ({ activity: older.activity || newer.activity }),
      read: async (demand) => {
        const activityAt = activityRevision
        const [nextPage, nextActivity] = await Promise.all([
          api.record(head),
          demand.activity ? api.activity(head) : Promise.resolve(undefined),
        ])
        return { page: nextPage, ...(nextActivity === undefined ? {} : { activity: nextActivity }), activityAt }
      },
      accept: (next) => {
        if (!alive) return true
        const expected = settledTip.current
        const acknowledged = expected === undefined || next.page.tip === expected || next.page.record.some((block) => block.id === expected)
        if (!acknowledged) return false
        settledTip.current = undefined
        const verdict = transientVerdict({
          previousTip: acceptedTip,
          tip: next.page.tip,
          awaitedSettlement: expected !== undefined,
          registerText: next.activity !== undefined && next.activityAt === activityRevision ? next.activity.text : undefined,
        })
        acceptedTip = next.page.tip
        setPage(next.page)
        if (next.activity !== undefined && next.activityAt === activityRevision) setActivity(next.activity)
        if (verdict.kind === "clear") setTransient("")
        else if (verdict.kind === "restore") setTransient(verdict.text)
        setOnline(true)
        return true
      },
      failed: () => {
        if (alive) setOnline(false)
      },
    })
    const refresh = (withActivity = true): void => reader.invalidate({ activity: withActivity })
    requestRefresh.current = refresh
    refresh()
    let connected = false
    let missedNotices = false
    const unsubscribe = subscribeNotices(serverUrl, {
      state: (ok) => {
        if (!alive) return
        setOnline(ok)
        if (!ok) {
          if (connected) missedNotices = true
          return
        }
        if (missedNotices) refresh()
        connected = true
        missedNotices = false
      },
      notice: (event) => {
        // A headless notice (`graph`) is other cursors' business.
        if (!alive || !("head" in event) || event.head !== head) return
        setOnline(true) // receiving a notice proves the shared stream stands
        switch (event.kind) {
          case "delta":
            activityRevision += 1
            setTransient((text) => text + event.text)
            return
          case "settled":
            activityRevision += 1
            settledTip.current = event.tip
            refresh(false)
            return
          case "queue":
            // §7.7/§10.6: the queue moved without a settlement — an
            // interrupt's flush, another glass's send, a landed
            // teaching. Re-read; never mirror: a stale count once aged
            // ten minutes over an idle machine and read as a block.
            refresh(false)
            return
          case "state":
            activityRevision += 1
            // §10.7: the notice restates the register whole — the glass
            // replaces, never merges, so no sign of life can go stale.
            setActivity((current) => ({ ...event.state, text: current.text }))
            return
          case "fault": {
            activityRevision += 1
            setTransient("")
            // The cause rides the banner: a bare code once left the
            // operator guessing which failure class was live while the
            // fault's own detail named it.
            const held = event.fault.detail
            const message = typeof held === "object" && held !== null && typeof (held as { message?: unknown }).message === "string" ? (held as { message: string }).message : undefined
            setNotice(message === undefined ? `${event.fault.code}` : `${event.fault.code} — ${message.slice(0, 160)}`)
            return
          }
        }
      },
    })
    return () => {
      alive = false
      reader.close()
      if (requestRefresh.current === refresh) requestRefresh.current = () => {}
      unsubscribe()
    }
  }, [serverUrl, head, api])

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
        requestRefresh.current(false)
        return true
      } catch (cause) {
        setNotice(cause instanceof Error ? cause.message : String(cause))
        return false
      }
    },
    [api, head],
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
        requestRefresh.current(false)
      } catch (cause) {
        setNotice(cause instanceof Error ? cause.message : String(cause))
      }
    },
    [api, head],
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

  const items: readonly FeedItem[] = useMemo(() => (page === undefined ? [] : buildFeed(page, activity.busy)), [page, activity.busy])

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
