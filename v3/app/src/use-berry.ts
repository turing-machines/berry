import { useCallback, useEffect, useMemo, useRef, useState } from "react"

import {
  BerryApi,
  type ComposeFile,
  type HeadActivity,
  type HeadEntry,
  type HeadPage,
  type Info,
  type JsonValue,
  type MachineEvent,
  isObject,
} from "./api"
import { CATALOG, NESTS, PRESSES, surfaceStatement } from "./spec-view"
import {
  blockPartRefs,
  buildFeed,
  clip,
  llmAssistantTexts,
  reportedScreens,
  type Display,
  settledOf,
  undrawnOf,
  pretty,
  queuedBubbles,
  type FeedItem,
  type FeedMode,
} from "./feed"

/**
 * The one stateful seam between the machine and the view. Owns the SSE
 * connection, the trajectory page, the streaming transient, activity,
 * optimistic sends and client-chronological ordering. The view renders what
 * this hook derives and calls its three actions: send, stop, setMode.
 *
 * Mirror law: the machine is the SSOT. `activity` mirrors the machine's
 * activity register — seeded from every page read (so a reload or reconnect
 * shows the running Step immediately) and refreshed by events in between.
 * Only the surface's own configuration and echoes (mode, drafts, optimistic
 * pending, the streaming transient) are glass-local state.
 *
 * Transient law: text deltas stream into a cursor bubble; the first
 * tool dispatch or idle FINALIZES it (the machine only acts after the whole
 * output folded); a refresh that brings the committed copy of the same text
 * retires it. A fault or a stop discards it — that output never landed.
 */
export type Activity = HeadActivity

const MACHINE_IDLE: Activity = { busy: false }

export type Transient = Readonly<{ text: string; streaming: boolean }>

type PendingInput = Readonly<{ id: string; text: string }>

/** What the composer hands over per attachment — the web File shape. */
export type PickedFile = Readonly<{ name: string; type: string; arrayBuffer(): Promise<ArrayBuffer> }>

export type VisibleItem = Readonly<{ item: FeedItem; order: number; isPending: boolean }>

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

const message = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause))

const toBase64 = (buffer: ArrayBuffer): string => {
  const bytes = new Uint8Array(buffer)
  let binary = ""
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(binary)
}

const NO_TRANSIENT: Transient = { text: "", streaming: false }

/** What this display can draw, named by the display itself — the same
 * catalog it announces to the machine, so what it PROMISES and what it
 * reports as undrawn can never disagree. */
const thisDisplay: Display = { draws: Object.keys(CATALOG), presses: PRESSES, nests: NESTS }

export const useBerry = (serverUrl: string) => {
  const api = useMemo(() => new BerryApi(serverUrl), [serverUrl])
  const [info, setInfo] = useState<Info>()
  const [online, setOnline] = useState(false)
  const [page, setPage] = useState<HeadPage>()
  const [activity, setActivity] = useState<Activity>(MACHINE_IDLE)
  const [transient, setTransient] = useState<Transient>(NO_TRANSIENT)
  /** Every Head this machine holds, and the one this surface is SHOWING.
   * A machine is not one conversation: calls fork Heads, daemons live on
   * their own, and each carries its own trajectory and its own face. The
   * compositor picks which one stands in front; the rest keep running. */
  const [heads, setHeads] = useState<readonly HeadEntry[]>([])
  const [open, setOpen] = useState<string>()
  /** The shown Head as the long-lived loops read it: they outlive any
   * render, so they must read the choice, not a copy of it. */
  const shown = useRef<string | undefined>(undefined)
  /** Blocks this session has already reported: the record is the durable
   * memory, this is only the guard between a send and its landing. */
  const reported = useRef<Set<string>>(new Set())
  const [mode, setMode] = useState<FeedMode>("chat")
  const [sending, setSending] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [pending, setPending] = useState<readonly PendingInput[]>([])
  const [notice, setNotice] = useState<string>()

  const localSequence = useRef(0)
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const refreshBusy = useRef(false)
  const refreshAgain = useRef(false)
  const orderMap = useRef(new Map<string, number>())
  const orderNext = useRef(0)

  const showNotice = useCallback((text: string) => {
    setNotice(text)
    if (noticeTimer.current !== undefined) clearTimeout(noticeTimer.current)
    noticeTimer.current = setTimeout(() => setNotice(undefined), 8000)
  }, [])

  /** Bubbles keep the order in which this surface first learned of them: a
   * send claims its place immediately, and the landed block adopts it through
   * the enqueued-block reference — an answer arriving later never jumps
   * ahead of an input typed earlier. */
  const claimOrder = useCallback((id: string, refs: readonly string[] = []): number => {
    const map = orderMap.current
    const existing = map.get(id)
    if (existing !== undefined) return existing
    for (const ref of refs) {
      const adopted = map.get(ref)
      if (adopted !== undefined) {
        map.set(id, adopted)
        return adopted
      }
    }
    const order = (orderNext.current += 1)
    map.set(id, order)
    return order
  }, [])

  const applyPage = useCallback(
    (next: HeadPage) => {
      // Claim orders over the whole trajectory, not the filtered feed, so a
      // mode switch never hands old blocks fresh late positions.
      for (const block of next.trajectory) claimOrder(block.id, blockPartRefs(block))
      setPage(next)
      // Every page read re-seeds the mirror from the machine's register.
      setActivity(next.activity ?? MACHINE_IDLE)
      // The stream register re-seeds the transient too: a reload
      // mid-generation shows the text streamed so far. Grow-only — an older
      // snapshot never truncates deltas that already arrived live.
      const streamed = next.activity?.streamed
      if (streamed !== undefined && streamed !== "") {
        setTransient((prior) => (streamed.length > prior.text.length ? { text: streamed, streaming: true } : prior))
      }
      setPending((prior) =>
        prior.filter((entry) => next.linked[entry.id] === undefined && !next.trajectory.some((b) => b.id === entry.id)),
      )
      // WHAT THIS SURFACE COULD NOT DRAW goes back to its author, once
      // (§7). The model is the only one who can mend an interface and the
      // only one who cannot see it; the record itself remembers what was
      // already said, so a reload never repeats a report.
      const alreadySaid = reportedScreens(next)
      for (const undrawn of undrawnOf(next, thisDisplay)) {
        if (alreadySaid.has(undrawn.block) || reported.current.has(undrawn.block)) continue
        reported.current.add(undrawn.block)
        void api
          .report(next.head.name, undrawn.block, {
            code: "interface_undrawn",
            detail: {
              facts: undrawn.facts,
              observed: "this surface drew the rest of it",
              mend: "write the interface again with what this surface draws, or say it in words",
            },
          } as never)
          .catch(() => reported.current.delete(undrawn.block))
      }

      // The committed copy retires the transient the moment it appears —
      // compared as the record KEEPS it, not as the model streamed it: a
      // page written in words leaves the text as bytes, so the two strings
      // stopped being equal and a stale transient stood beside its own
      // settled copy until the next pass replaced it.
      const committed = llmAssistantTexts(next)
      setTransient((prior) => {
        if (prior.text === "") return prior
        // The preview belongs to a pass that is RUNNING. Two ways it ends:
        // its settled copy appears, or the machine reports that no pass is
        // running at all — and the second is not a fallback, it is the
        // whole law. A message whose words were ENTIRELY a written screen
        // settles with no text parts, so its settled copy is empty and can
        // never be matched: a live session watched the pending chip stand
        // beside its own landed one for good.
        if (committed.includes(settledOf(prior.text))) return NO_TRANSIENT
        return next.activity?.busy === true ? prior : NO_TRANSIENT
      })
    },
    [claimOrder],
  )

  const refresh = useCallback(
    async (root: string) => {
      applyPage(await api.headPage(root))
      // The list is the compositor's own mirror: what else is running, and
      // what face each Head wears. It rides the same read, so a taskbar
      // never invents a state the machine did not report.
      setHeads(await api.heads().catch(() => []))
    },
    [api, applyPage],
  )

  const scheduleRefresh = useCallback(
    (root: string) => {
      if (refreshBusy.current) {
        refreshAgain.current = true
        return
      }
      refreshBusy.current = true
      void (async () => {
        do {
          refreshAgain.current = false
          try {
            await refresh(root)
          } catch {
            // The connection loop owns the offline signal.
          }
        } while (refreshAgain.current)
        refreshBusy.current = false
      })()
    },
    [refresh],
  )

  useEffect(() => {
    const controller = new AbortController()
    let disposed = false

    const handle = (root: string, event: MachineEvent): void => {
      if (event.kind === "fault") {
        const detail = event.fault.detail === undefined ? "" : ` ${clip(pretty(event.fault.detail), 160)}`
        showNotice(`fault: ${event.fault.code}${detail}`)
        // A faulted pass commits nothing; its stream must not linger — and
        // the mirror re-reads the machine instead of guessing what died.
        setTransient(NO_TRANSIENT)
        scheduleRefresh(root)
        return
      }
      if (event.head !== shown.current) {
        // Another Head moved: this feed is untouched, and the compositor's
        // list is not — a Head that starts working must show it.
        if (event.kind === "status" || event.kind === "committed") {
          void api
            .heads()
            .then(setHeads)
            .catch(() => undefined)
        }
        return
      }
      if (event.kind === "status") {
        if (event.status === "generating") {
          // The number carries: a pass writing a file into a call sends no
          // text at all, and a frozen label reads as a dead connection.
          setActivity({ busy: true, phase: "generating", ...(event.produced !== undefined ? { produced: event.produced } : {}) })
        } else if (event.status === "thinking") {
          // The pass is reasoning: alive, producing nothing yet. Reported
          // so a long think never wears the same face as a hung call — and
          // carrying how much it has thought, because a spinner without a
          // number cannot tell a model that is thinking from a connection
          // that died mid-thought.
          setActivity({ busy: true, phase: "thinking", ...(event.thought !== undefined ? { thought: event.thought } : {}) })
        } else if (event.status === "tool") {
          // The model only dispatches after its whole output folded: the
          // streamed text is final — freeze the bubble, drop the cursor.
          setActivity(event.tool === undefined ? { busy: true, phase: "tool" } : { busy: true, phase: "tool", tool: event.tool })
          setTransient((prior) => (prior.streaming ? { text: prior.text, streaming: false } : prior))
        } else {
          setActivity(MACHINE_IDLE)
          setTransient((prior) => (prior.streaming ? { text: prior.text, streaming: false } : prior))
          scheduleRefresh(root)
        }
        return
      }
      if (event.kind === "text") {
        setActivity({ busy: true, phase: "generating" })
        // A finalized transient belongs to the previous pass; a new delta
        // starts a new stream.
        setTransient((prior) =>
          prior.streaming ? { text: prior.text + event.delta, streaming: true } : { text: event.delta, streaming: true },
        )
        return
      }
      scheduleRefresh(root)
    }

    const poll = async (root: string): Promise<void> => {
      // Fallback for transports without response streaming (native fetch).
      while (!disposed) {
        await refresh(shown.current ?? root)
        setOnline(true)
        await pause(2000)
      }
    }

    const loop = async (): Promise<void> => {
      while (!disposed) {
        try {
          const got = await api.info(controller.signal)
          setInfo(got)
          // The surface states itself on every connect: the announcement is
          // runtime, so a machine that restarted knows nothing until now.
          // A REFUSED announcement is never swallowed: this text IS what the
          // model may ask this surface for, and a machine holding none of it
          // leaves the model guessing at a language nobody published. It
          // must not stop the connect — the chat still works — but it stops
          // being invisible.
          await api.announce("web", surfaceStatement()).catch((error: unknown) => {
            console.error("berry: this surface could not state itself", error)
          })
          // Subscribe BEFORE the first page read: a delta arriving while
          // the snapshot is in flight lands in the handler, and the seeded
          // (longer) snapshot then absorbs it — nothing falls into the seam
          // between fetch and subscribe.
          shown.current ??= got.root
          const stream = api.events((event) => handle(shown.current ?? got.root, event), controller.signal)
          stream.catch(() => {})
          await refresh(shown.current ?? got.root)
          setOnline(true)
          try {
            await stream
          } catch (cause) {
            if (message(cause).includes("streaming unsupported")) await poll(shown.current ?? got.root)
            else throw cause
          }
          setOnline(false)
        } catch {
          if (disposed) return
          setOnline(false)
          // Offline the machine is unreachable: the mirror holds no claim.
          setActivity(MACHINE_IDLE)
        }
        await pause(1500)
      }
    }
    void loop()
    return () => {
      disposed = true
      controller.abort()
      if (noticeTimer.current !== undefined) clearTimeout(noticeTimer.current)
    }
  }, [api, refresh, scheduleRefresh, showNotice])

  /** One submission = one user message: text and/or draft files together.
   * The optimistic bubble names every file; the landed copy retires it. */
  const send = useCallback(
    async (text: string, files: readonly PickedFile[] = []): Promise<boolean> => {
      const root = shown.current ?? info?.root
      const trimmed = text.trim()
      if (root === undefined || (trimmed === "" && files.length === 0) || sending) return false
      setSending(true)
      const localId = `local-${(localSequence.current += 1)}`
      claimOrder(localId)
      const echo = [...(trimmed === "" ? [] : [trimmed]), ...files.map((file) => `📎 ${file.name}`)].join("\n")
      setPending((prior) => [...prior, { id: localId, text: echo }])
      try {
        const encoded: ComposeFile[] = []
        for (const file of files) {
          encoded.push({ data: toBase64(await file.arrayBuffer()), mediaType: file.type, label: file.name })
        }
        const enqueued =
          encoded.length === 0 ? await api.submit(root, trimmed) : await api.compose(root, trimmed, encoded)
        if (enqueued !== "") {
          const order = orderMap.current.get(localId)
          if (order !== undefined) orderMap.current.set(enqueued, order)
          setPending((prior) => prior.map((entry) => (entry.id === localId ? { id: enqueued, text: echo } : entry)))
        }
        scheduleRefresh(root)
        return true
      } catch (cause) {
        setPending((prior) => prior.filter((entry) => entry.id !== localId))
        showNotice(message(cause))
        return false
      } finally {
        setSending(false)
      }
    },
    [api, claimOrder, info, scheduleRefresh, sending, showNotice],
  )

  /** A user act on a rendered screen: fire-and-forget ingress; the record
   * and any reply arrive back through the ordinary page reads. */
  const screenEvent = useCallback(
    (block: string, event: unknown) => {
      const root = shown.current ?? info?.root
      if (root === undefined) return
      void api
        .event(root, block, event as never)
        .then(() => scheduleRefresh(root))
        .catch((cause) => showNotice(message(cause)))
    },
    [api, info, scheduleRefresh, showNotice],
  )

  /**
   * WHAT WENT WRONG INSIDE A LIVE PAGE, back to the one who wrote it. The
   * page's author never sees it run: a blocked library, a module that
   * 404s, a reference error on the first line — all of it happened where
   * only a person with DevTools open could see, and a live tape watched
   * the model spend ten passes guessing at a black screen while the
   * browser had known the answer from the first second. It travels the
   * same road a card's undrawn components already take.
   */
  const screenFault = useCallback(
    (block: string, fault: unknown) => {
      const root = shown.current ?? info?.root
      const value = fault as JsonValue
      if (root === undefined || !isObject(value) || typeof value["code"] !== "string") return
      void api
        .report(root, block, value)
        .then(() => scheduleRefresh(root))
        .catch(() => undefined)
    },
    [api, info, scheduleRefresh],
  )

  const stop = useCallback(async () => {
    const root = shown.current ?? info?.root
    if (root === undefined || stopping) return
    setStopping(true)
    try {
      await api.interrupt(root)
      // The fenced output is discarded by the machine; discard its echo.
      // The mirror is NOT cleared here — the machine decides when the Step
      // is actually fenced; the refresh brings its verdict.
      setTransient(NO_TRANSIENT)
      scheduleRefresh(root)
    } catch (cause) {
      showNotice(message(cause))
    } finally {
      setStopping(false)
    }
  }, [api, info, scheduleRefresh, showNotice, stopping])

  const feed = useMemo(() => (page === undefined ? [] : buildFeed(page, mode)), [page, mode])

  /** The rendered list: committed items, the machine's queued inputs and
   * optimistic sends merged by the client-chronological order the surface
   * claimed for each of them. */
  const visible = useMemo((): readonly VisibleItem[] => {
    const entries: VisibleItem[] = feed.map((item) => ({
      item,
      // A derived row (files, a screen, the words standing after an inline
      // card) adopts the chronology of the block it came with; claiming a
      // fresh order would drift it to the tail on the next full page read.
      order: claimOrder(item.id, "source" in item && typeof item.source === "string" ? [item.source] : []),
      isPending: false,
    }))
    // Machine-accepted inputs that have not landed render from the
    // machine's own queue — a reload mid-Step keeps them visible.
    if (page !== undefined) {
      for (const bubble of queuedBubbles(page)) {
        entries.push({ item: bubble, order: claimOrder(bubble.id), isPending: true })
      }
    }
    for (const entry of pending) {
      entries.push({
        item: { kind: "bubble", id: entry.id, role: "user", text: entry.text, extras: [], attachments: [] } as FeedItem,
        order: claimOrder(entry.id),
        isPending: true,
      })
    }
    return [...entries].sort((a, b) => a.order - b.order)
  }, [claimOrder, feed, page, pending])

  const queued = page?.head.inputQueue.length ?? 0
  const closed = page?.head.status === "closed"
  // Busy is the machine's own claim (the mirrored register) plus the one
  // glass-local span the machine cannot know yet: a submit in flight. A
  // non-empty queue on an idle machine is NOT busy — after a stop the
  // unanswered mail stays queued and renders as pending bubbles instead
  // of an eternal spinner.
  const busy = sending || activity.busy

  /**
   * Bring another Head to the front. The feed, the pane and every act
   * follow it: one surface, many Heads, and the choice is the surface's —
   * the machine keeps running all of them either way.
   */
  const openHead = useCallback(
    (name: string) => {
      if (shown.current === name) return
      shown.current = name
      setOpen(name)
      setPage(undefined)
      setTransient(NO_TRANSIENT)
      setActivity(MACHINE_IDLE)
      scheduleRefresh(name)
    },
    [scheduleRefresh],
  )

  return {
    info,
    online,
    heads,
    /** The Head standing in front: what the feed, the pane and every act
     * name. Before the first connect there is none. */
    head: open ?? info?.root,
    openHead,
    page,
    mode,
    setMode,
    visible,
    transient,
    activity,
    busy,
    queued,
    closed,
    sending,
    stopping,
    notice,
    dismissNotice: () => setNotice(undefined),
    send,
    stop,
    screenEvent,
    screenFault,
  }
}
