import { errorMessage } from "../../../utils/errors.cjs"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { NoticesPage, StatePage, UsagePage, WireContext, WireConversation, WireInputPart, WireJson, WireBrowser, WireGenerating, WireRecording, WireSession } from "../../../server/wire.ts"
import { Api } from "./api.ts"
import { attentive, subscribeAttention } from "./attention"
import { HEARTBEAT_TIMEOUT_MS } from "../../../server/wire.ts"
import { clientEnvironment } from "./client-environment"
import { joinFeed, nextWindow, PAGE, type Feed } from "./feed-store.ts"
import { useActive } from "./use-active.ts"
import { sessionForming, withForming } from "./forming.ts"
import { parseJson } from "../../../utils/parse-json.cjs"

export type MachineHandle = Readonly<{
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
  context: WireContext | undefined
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
  error: string | undefined
  data(address: string): string
  linkPreview: Api["linkPreview"]
  send(content: readonly WireInputPart[]): Promise<boolean>
  report(address: string, event: WireJson): Promise<boolean>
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

export const useMachine = (url: string, sessid?: string, recording?: string): MachineHandle => {
  const active = useActive()
  const api = useMemo(() => new Api(url, sessid, recording), [url, sessid, recording])
  const [state, setState] = useState<StatePage>(empty)
  const [context, setContext] = useState<WireContext>()
  const [feed, setFeed] = useState<Feed>()
  const held = useRef<Feed>(undefined)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const loading = useRef(false)
  const [browsers, setBrowsers] = useState<readonly WireBrowser[]>([])
  const [recordings, setRecordings] = useState<readonly WireRecording[]>([])
  const [sessions, setSessions] = useState<readonly WireSession[]>([])
  // What each session's generation is making right now, as the events socket tells it; gone with the socket.
  const [generating, setGenerating] = useState<ReadonlyMap<string, WireGenerating>>(new Map())
  const [live, setLive] = useState(false)
  const [error, setError] = useState<string>()
  const refreshNumber = useRef(0)
  const hold = (next: Feed | undefined): void => { held.current = next; setFeed(next) }

  const refresh = useCallback(async (): Promise<void> => {
    const number = ++refreshNumber.current
    try {
      const before = await api.state()
      if (before.resetting) {
        if (number === refreshNumber.current) {
          setState(before)
          setContext(undefined)
          hold(undefined)
          setBrowsers([])
          setRecordings([])
          setSessions([])
        }
        return
      }
      const nextContext = await api.compile()
      // The window grows at its end: only what the line says since the newest message held is asked for.
      const window = held.current
      const page = await api.conversation(nextWindow(window))
      const nextState = await api.state()
      const nextBrowsers = await api.browsers()
      const nextRecordings = await api.recordings()
      const nextSessions = await api.sessions()
      if (number !== refreshNumber.current) return
      if (before.generation !== nextState.generation || before.head !== nextState.head || page.head !== nextState.head) return
      setState(nextState)
      setBrowsers(nextBrowsers)
      setRecordings(nextRecordings)
      setSessions(nextSessions)
      setContext(nextContext)
      hold(joinFeed(window, page, window === undefined ? "tail" : "newer"))
      setError(undefined)
    } catch (fault) {
      if (number === refreshNumber.current) setError(errorMessage(fault))
    }
  }, [api])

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
        if (!disposed) { setError(errorMessage(fault)); reconnect = setTimeout(() => void connect(), 2000) }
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
        setGenerating(held => { const next = new Map(held); if (told.done === true) next.delete(told.session); else next.set(told.session, told); return next })
      }
      current.onerror = () => { if (!disposed) setLive(false); current.close() }
      current.onclose = () => {
        clearTimeout(heartbeat)
        setGenerating(new Map())
        unwatch?.()
        if (disposed) return
        setLive(false)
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
    const window = held.current
    if (window?.older === undefined || loading.current) return
    loading.current = true
    setLoadingOlder(true)
    try {
      const page = await api.conversation({ limit: PAGE, before: window.older })
      // The window may have grown at its end meanwhile; the older page still joins its front unless the line changed.
      const current = held.current
      if (current?.older === window.older) hold(joinFeed(current, page, "older"))
    } catch (fault) { setError(errorMessage(fault)) }
    finally { loading.current = false; setLoadingOlder(false) }
  }, [api])

  const perform = useCallback(async (operation: () => Promise<void>): Promise<boolean> => {
    setError(undefined)
    try {
      await operation()
      return true
    } catch (fault) {
      setError(errorMessage(fault))
      return false
    } finally {
      void refresh()
    }
  }, [refresh])

  const own = sessid === undefined ? [...generating.values()].find(told => told.root) : generating.get(sessid)
  return {
    identity: state.identity,
    generation: state.generation,
    reset: async () => {
      if (!state.generation) throw new Error("This machine does not offer reset. Update its runtime first.")
      const next = await api.reset(state.generation)
      refreshNumber.current++
      setContext(undefined)
      hold(undefined)
      setBrowsers([])
      setError(undefined)
      setState(next)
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
    context,
    // The step being made stands at the conversation's end while its generation lasts: this line's own, a session's
    // by its name and the chat's by `root`.
    conversation: recording === undefined ? withForming(feed, own) : feed,
    olderAvailable: feed?.older !== undefined,
    loadingOlder,
    older,
    notices: (since) => api.notices(since),
    usage: () => api.usage(),
    browsers,
    recordings: [...recordings].sort((a, b) => (b.began ?? "").localeCompare(a.began ?? "")),
    sessions: sessions.map(session => sessionForming(session, generating.get(session.sessid))),
    screens: () => api.screens(AbortSignal.timeout(10_000)),
    error: error ?? state.failure,
    data: (address) => api.data(address),
    linkPreview: api.linkPreview,
    send: (content) => perform(() => api.send(content)),
    report: (address, event) => perform(() => api.screenInput(address, { event }, AbortSignal.timeout(300_000))),
    resume: async () => { await perform(() => api.resume()) },
    interrupt: async (session?: string) => { await perform(() => api.interrupt(session)) },
    selectModel: async (name) => { await perform(() => api.selectModel(name)) },
  }
}
