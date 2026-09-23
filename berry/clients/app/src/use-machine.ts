import { errorMessage } from "../../../utils/errors.cjs"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { NoticesPage, StatePage, UsagePage, WireContext, WireConversation, WireInputPart, WireJson, WireBrowser, WireGenerating, WireRecording, WireSession } from "../../../server/wire.ts"
import { Api, ApiError } from "./api.ts"
import { attentive, subscribeAttention } from "./attention"
import { HEARTBEAT_TIMEOUT_MS } from "../../../server/wire.ts"
import { clientEnvironment } from "./client-environment"
import { joinFeed, nextWindow, PAGE } from "./feed-store.ts"
import { useActive } from "./use-active.ts"
import { sessionForming, withForming } from "./forming.ts"
import { parseJson } from "../../../utils/parse-json.cjs"
import { useWorkspacePresentation } from "./presentation-context"
import type { ConversationPresentation, ConversationSnapshot } from "./workspace-presentation.ts"

export type MachineHandle = Readonly<{
  view?: ConversationPresentation
  mediaRequests: NonNullable<StatePage["mediaRequests"]>
  callUrl: string
  recordUrl: string
  identity: string | undefined
  generation: string | undefined
  reset(): Promise<void>
  live: boolean
  head: string
  busy: boolean
  status: StatePage["status"]
  currentModel: string | null
  models: readonly string[]
  compile(): Promise<WireContext>
  refresh(): Promise<void>
  /** The window this client holds of the line: a tail, the older pages it asked for, the messages since. */
  conversation: WireConversation | undefined
  /** Whether a page of older messages waits before the window. */
  olderAvailable: boolean
  loadingOlder: boolean
  /** Join the next older page to the front of the window. */
  older(): Promise<void>
  /** Replies after the head this client last saw with the person present. */
  notices(since?: string): Promise<NoticesPage>
  /** What the machine's generations have cost, and the budget they stand under. */
  usage(): Promise<UsagePage>
  browsers: readonly WireBrowser[]
  /** The machine's recordings at the head, newest first: what the Berry card lists and a chip opens. */
  recordings: readonly WireRecording[]
  /** The machine's sessions as they stand now, status and title: the open ones the Berry card lists, and what a
   * launch row in the feed says of its session, since the feed's own copy is as old as its reading. */
  sessions: readonly WireSession[]
  /** The pages Berry made, as the machine lists them now: what a screen link may open. */
  screens(): Promise<readonly Readonly<{ address: string; title: string }>[]>
  error: Readonly<{ kind: "refresh" | "request"; message: string; code?: string }> | undefined
  failure: string | undefined
  control: "stop" | "resume" | undefined
  controlNotice: string | undefined
  data(address: string): string
  /** Where a line of the recording this handle reads is heard again. */
  recordingSound: Api["recordingSound"]
  linkPreview: Api["linkPreview"]
  send(content: readonly WireInputPart[], inputId: string): Promise<string>
  report(address: string, report: Readonly<{ event: WireJson; set?: readonly Readonly<{ statePath: string; value: WireJson }>[] }>): Promise<boolean>
  resume(): Promise<void>
  /** The one Stop: the chat's reply, or the session named. */
  interrupt(session?: string): Promise<void>
  selectModel(name: string): Promise<void>
}>

const empty: StatePage = { head: "", busy: false, status: "ready", model: null, models: [] }

/** The events socket's word when it says what a generation is making; nothing for any other word. */
const generatingOf = (data: unknown): WireGenerating | undefined => {
  if (typeof data !== "string" || !data.includes('"generating"')) return undefined
  try {
    const value = parseJson(data) as Partial<WireGenerating> | null
    return value?.kind === "generating" && typeof value.session === "string" ? value as WireGenerating : undefined
  } catch { return undefined }
}

export const useMachine = (url: string, sessid?: string, recording?: string, halted = false): MachineHandle => {
  // The wire stands while the app is in front and its owner has not halted it: a refusal that is the account's own
  // standing (its plan ended) is answered on the account screen, and a wire that kept asking the refused machine
  // every second under that screen was a retry loop nobody could end (Cloud witness, 2026-09-22).
  const active = useActive() && !halted
  const api = useMemo(() => new Api(url, sessid, recording), [url, sessid, recording])
  const presentation = useWorkspacePresentation()
  const view = useMemo(() => presentation?.conversation(`${url}/${recording ?? sessid ?? "root"}`), [presentation, url, sessid, recording])
  const [snapshot, setSnapshot] = useState<ConversationSnapshot>(view?.snapshot ?? { state: empty, browsers: [], recordings: [], sessions: [] })
  const { state, feed, browsers, recordings, sessions } = snapshot
  const held = useRef(snapshot)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const loading = useRef(false)
  // Drafts remain until the graph acknowledges them, including across socket reconnects.
  const [generating, setGenerating] = useState<ReadonlyMap<string, WireGenerating>>(new Map())
  const [live, setLive] = useState(false)
  const [error, setError] = useState<MachineHandle["error"]>()
  const [control, setControl] = useState<MachineHandle["control"]>()
  const [controlNotice, setControlNotice] = useState<string>()
  const controlling = useRef(false)
  const refreshNumber = useRef(0)
  const refreshing = useRef<Promise<void> | undefined>(undefined)
  const refreshEpoch = useRef(-1)
  const dirty = useRef(false)
  const hold = (next: ConversationSnapshot): void => {
    held.current = next
    if (view) view.snapshot = next
    setSnapshot(next)
  }

  const refresh = useCallback(async (): Promise<void> => {
    dirty.current = true
    if (refreshing.current && refreshEpoch.current === refreshNumber.current) return refreshing.current
    const number = refreshNumber.current
    refreshEpoch.current = number
    refreshing.current = (async () => {
      while (dirty.current && number === refreshNumber.current) {
        dirty.current = false
        try {
          const before = await api.state()
          if (before.resetting) {
            if (number === refreshNumber.current) {
              hold({ state: before, browsers: [], recordings: [], sessions: [] })
              setGenerating(new Map())
            }
            break
          }
          const window = held.current.state.generation !== undefined && held.current.state.generation !== before.generation ? undefined : held.current.feed
          const [page, nextBrowsers, nextRecordings, nextSessions] = await Promise.all([
            api.conversation(nextWindow(window)), api.browsers(), api.recordings(), api.sessions(),
          ])
          const nextState = await api.state()
          if (number !== refreshNumber.current) return
          if (before.generation !== nextState.generation || before.head !== nextState.head || page.head !== nextState.head) { dirty.current = true; continue }
          const replaced = held.current.state.generation !== undefined && held.current.state.generation !== nextState.generation
          hold({ state: nextState, browsers: nextBrowsers, recordings: nextRecordings, sessions: nextSessions,
            feed: joinFeed(window === undefined ? undefined : held.current.feed, page, window === undefined ? "tail" : "newer"),
          })
          setGenerating(held => replaced ? new Map() : new Map([...held].filter(([at, progress]) => !page.settled?.includes(at) && (!page.stale || progress.done !== true))))
          setError(held => held?.kind === "refresh" ? undefined : held)
        } catch (fault) {
          if (number === refreshNumber.current) setError({ kind: "refresh", message: errorMessage(fault), ...(fault instanceof ApiError ? { code: fault.code } : {}) })
        }
      }
    })().finally(() => { if (refreshEpoch.current === number) refreshing.current = undefined })
    return refreshing.current
  }, [api, view])

  useEffect(() => {
    if (!active) { setLive(false); return }
    let disposed = false
    let retry = 250
    let reconnect: ReturnType<typeof setTimeout> | undefined
    let heartbeat: ReturnType<typeof setTimeout> | undefined
    let socket: WebSocket | undefined
    void refresh()
    const Socket = globalThis.WebSocket
    if (Socket === undefined) return
    const connect = async (): Promise<void> => {
      if (disposed) return
      let current: WebSocket
      try { current = await clientEnvironment.socket(api.events()) }
      catch (fault) {
        if (!disposed) { setError({ kind: "refresh", message: errorMessage(fault) }); reconnect = setTimeout(() => void connect(), 2000) }
        return
      }
      if (disposed) { current.close(); return }
      socket = current
      const alive = (): void => {
        clearTimeout(heartbeat)
        heartbeat = setTimeout(() => current.close(), HEARTBEAT_TIMEOUT_MS)
      }
      alive()
      // The one word a client says on the wakeup wire: whether the person is looking at it.
      let unwatch: (() => void) | undefined
      const attend = (present: boolean): void => { if (current.readyState === current.OPEN) current.send(JSON.stringify({ attention: present })) }
      current.onopen = () => {
        if (disposed) return
        retry = 250
        alive()
        setLive(true)
        attend(attentive())
        unwatch = subscribeAttention(attend)
        void refresh()
      }
      current.onmessage = event => {
        if (disposed) return
        alive()
        // What a generation is making comes whole in the word itself and is drawn as it is: no reading follows it.
        // Every other word is a wakeup: machine-wide activity, never the selected session's status.
        const told = generatingOf(event.data)
        if (told === undefined) { void refresh(); return }
        setGenerating(current => {
          const next = new Map(current)
          const own = recording === undefined && (sessid === undefined ? told.root : told.session === sessid)
          // Other sessions contribute only their current presence, not drafts
          // that this conversation can never acknowledge from its own history.
          if (!own) for (const [at, progress] of next) if (progress.session === told.session) next.delete(at)
          if ((own || !told.done) && !held.current.feed?.settled?.includes(told.at)) next.set(told.at, { ...next.get(told.at), ...told })
          return next
        })
        if (told.done) void refresh()
      }
      current.onerror = () => { if (!disposed) setLive(false); current.close() }
      current.onclose = () => {
        clearTimeout(heartbeat)
        unwatch?.()
        if (disposed) return
        setLive(false)
        // Browsers hide a refused WebSocket handshake. HTTP carries the authority's actual reason.
        void refresh()
        reconnect = setTimeout(connect, retry)
        retry = Math.min(retry * 2, 5000)
      }
    }
    connect()
    return () => {
      disposed = true
      refreshNumber.current++
      clearTimeout(reconnect)
      clearTimeout(heartbeat)
      socket?.close()
    }
  }, [api, refresh, active])

  const older = useCallback(async (): Promise<void> => {
    const window = held.current.feed
    if (window?.older === undefined || loading.current) return
    loading.current = true
    setLoadingOlder(true)
    try {
      const page = await api.conversation({ limit: PAGE, before: window.older })
      // The window may have grown at its end meanwhile; the older page still joins its front unless the line changed.
      const current = held.current.feed
      if (current?.older === window.older) hold({ ...held.current, feed: joinFeed(current, page, "older") })
    } catch (fault) { setError({ kind: "refresh", message: errorMessage(fault) }) }
    finally { loading.current = false; setLoadingOlder(false) }
  }, [api])

  const perform = useCallback(async (operation: () => Promise<void>): Promise<boolean> => {
    setError(undefined)
    try {
      await operation()
      return true
    } catch (fault) {
      setError({ kind: "request", message: "That request could not be confirmed. Check your connection and try again.", ...(fault instanceof ApiError ? { code: fault.code } : {}) })
      return false
    } finally {
      void refresh()
    }
  }, [refresh])

  const compile = useCallback(() => api.compile(), [api])
  const command = async (kind: "stop" | "resume", operation: () => Promise<void>) => {
    if (controlling.current || (kind === "resume" && held.current.state.busy)) return
    controlling.current = true
    setControl(kind); setControlNotice(undefined)
    try {
      const accepted = await perform(operation)
      if (accepted && kind === "stop") setControlNotice("Stop requested. Actions already completed will not be undone.")
      if (!accepted) setError(previous => ({ ...previous, kind: "request", message: kind === "stop"
        ? "Could not confirm the stop. Berry may still be working. Check your connection and try Stop again."
        : "Could not continue the reply. Check your connection and try again." }))
      // Refresh may be waiting for a sleeping host. It must not lock the person's controls indefinitely.
      let timer: ReturnType<typeof setTimeout> | undefined
      try { await Promise.race([refresh(), new Promise<void>(resolve => { timer = setTimeout(resolve, 5000) })]) }
      finally { clearTimeout(timer) }
    } finally { controlling.current = false; setControl(undefined) }
  }
  const own = [...generating.values()].filter(told => sessid === undefined ? told.root : told.session === sessid)
  return {
    ...(view === undefined ? {} : { view }),
    identity: state.identity,
    generation: state.generation,
    reset: async () => {
      if (!state.generation) throw new Error("This agent cannot be reset yet. Update Berry first.")
      const next = await api.reset(state.generation)
      refreshNumber.current++
      hold({ state: next, browsers: [], recordings: [], sessions: [] })
      setGenerating(new Map())
      setError(undefined)
      void refresh()
    },
    live,
    callUrl: api.events().replace(/\/events$/, "/voice"),
    mediaRequests: state.mediaRequests ?? [],
    recordUrl: api.events().replace(/\/events$/, "/record"),
    head: state.head,
    // A recording's transcript is no computation: nothing is ever thinking in it. The machine's own busy belongs
    // to the root feed, and a session's to its own line; only they show the typing bubble.
    busy: recording === undefined ? state.busy : false,
    status: state.status,
    currentModel: state.model,
    models: state.models,
    compile,
    refresh,
    // The step being made stands at the conversation's end while its generation lasts: this line's own, a session's
    // by its name and the chat's by `root`.
    conversation: recording === undefined ? own.reduce((held, progress) => withForming(held, progress), feed) : feed,
    olderAvailable: feed?.older !== undefined,
    loadingOlder,
    older,
    notices: (since) => api.notices(since),
    usage: () => api.usage(),
    browsers,
    recordings: [...recordings].sort((a, b) => (b.began ?? "").localeCompare(a.began ?? "")),
    sessions: sessions.map(session => sessionForming(session, [...generating.values()].findLast(progress => progress.session === session.sessid))),
    screens: () => api.screens(AbortSignal.timeout(10_000)),
    error,
    failure: state.failure,
    control,
    controlNotice,
    data: (address) => api.data(address),
    recordingSound: api.recordingSound,
    linkPreview: api.linkPreview,
    send: async (content, inputId) => {
      setControlNotice(undefined)
      try { return await api.send(content, inputId, state.generation) }
      finally { void refresh() }
    },
    report: (address, report) => perform(() => api.screenInput(address, report, AbortSignal.timeout(300_000))),
    resume: () => command("resume", () => api.resume()),
    interrupt: (session?: string) => command("stop", () => api.interrupt(session)),
    selectModel: async (name) => { await perform(() => api.selectModel(name)) },
  }
}
