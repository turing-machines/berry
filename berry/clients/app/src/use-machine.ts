import { errorMessage } from "../../../utils/errors.cjs"
import { parseJson } from "../../../utils/parse-json.cjs"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { Notification, StatePage, WireContext, WireConversation, WireInputPart, WireJson, WireBrowser } from "../../../server/wire.ts"
import { Api } from "./api.ts"
import { HEARTBEAT_TIMEOUT_MS } from "../../../server/wire.ts"
import { clientEnvironment } from "./client-environment"
import { useActive } from "./use-active.ts"

export type MachineHandle = Readonly<{
  callUrl: string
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
  conversation: WireConversation | undefined
  browsers: readonly WireBrowser[]
  error: string | undefined
  data(address: string): string
  linkPreview: Api["linkPreview"]
  send(content: readonly WireInputPart[]): Promise<boolean>
  report(address: string, event: WireJson): Promise<boolean>
  resume(): Promise<void>
  interrupt(): Promise<void>
  selectModel(name: string): Promise<void>
}>

const empty: StatePage = { head: "", busy: false, status: "ready", model: null, models: [] }

export const useMachine = (url: string): MachineHandle => {
  const active = useActive()
  const api = useMemo(() => new Api(url), [url])
  const [state, setState] = useState<StatePage>(empty)
  const [context, setContext] = useState<WireContext>()
  const [conversation, setConversation] = useState<WireConversation>()
  const [browsers, setBrowsers] = useState<readonly WireBrowser[]>([])
  const [live, setLive] = useState(false)
  const [error, setError] = useState<string>()
  const refreshNumber = useRef(0)

  const refresh = useCallback(async (): Promise<void> => {
    const number = ++refreshNumber.current
    try {
      const before = await api.state()
      if (before.resetting) {
        if (number === refreshNumber.current) {
          setState(before)
          setContext(undefined)
          setConversation(undefined)
          setBrowsers([])
        }
        return
      }
      const nextContext = await api.compile()
      const nextConversation = await api.conversation()
      const nextState = await api.state()
      const nextBrowsers = await api.browsers()
      if (number !== refreshNumber.current) return
      if (before.generation !== nextState.generation || before.head !== nextState.head || nextConversation.head !== nextState.head) return
      setState(nextState)
      setBrowsers(nextBrowsers)
      setContext(nextContext)
      setConversation(nextConversation)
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
      current.onopen = () => {
        if (disposed) return
        retry = 250
        alive()
        setLive(true)
        void refresh()
      }
      current.onmessage = (event) => {
        if (disposed) return
        alive()
        try {
          const notification = parseJson(String(event.data)) as Notification | StatePage
          if ("kind" in notification && notification.kind === "activity") setState((held) => ({ ...held, busy: notification.busy }))
        } catch { /* A subsequent snapshot is authoritative. */ }
        void refresh()
      }
      current.onerror = () => { if (!disposed) setLive(false); current.close() }
      current.onclose = () => {
        clearTimeout(heartbeat)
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

  return {
    identity: state.identity,
    generation: state.generation,
    reset: async () => {
      if (!state.generation) throw new Error("This machine does not offer reset. Update its runtime first.")
      const next = await api.reset(state.generation)
      refreshNumber.current++
      setContext(undefined)
      setConversation(undefined)
      setBrowsers([])
      setError(undefined)
      setState(next)
      void refresh()
    },
    live,
    callUrl: api.events().replace(/\/events$/, "/call"),
    head: state.head,
    busy: state.busy,
    status: state.status,
    currentModel: state.model,
    models: state.models,
    context,
    conversation,
    browsers,
    error: error ?? state.failure,
    data: (address) => api.data(address),
    linkPreview: api.linkPreview,
    send: (content) => perform(() => api.send(content)),
    report: (address, event) => perform(() => api.screenInput(address, { event }, AbortSignal.timeout(300_000))),
    resume: async () => { await perform(() => api.resume()) },
    interrupt: async () => { await perform(() => api.interrupt()) },
    selectModel: async (name) => { await perform(() => api.selectModel(name)) },
  }
}
