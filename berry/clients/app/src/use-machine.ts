import { errorMessage } from "../../../utils/errors.cjs"
import { parseJson } from "../../../utils/parse-json.cjs"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { Notification, StatePage, WireContext, WireInputPart, WireJson, WireBrowser } from "../../../server/wire.ts"
import { Api } from "./api.ts"

export type MachineHandle = Readonly<{
  live: boolean
  head: string
  busy: boolean
  status: StatePage["status"]
  currentModel: string | null
  models: readonly string[]
  context: WireContext | undefined
  browsers: readonly WireBrowser[]
  error: string | undefined
  data(address: string): string
  send(content: readonly WireInputPart[]): Promise<boolean>
  report(address: string, event: WireJson): Promise<boolean>
  resume(): Promise<void>
  interrupt(): Promise<void>
  selectModel(name: string): Promise<void>
}>

const empty: StatePage = { head: "", busy: false, status: "ready", model: null, models: [] }

export const useMachine = (url: string): MachineHandle => {
  const api = useMemo(() => new Api(url), [url])
  const [state, setState] = useState<StatePage>(empty)
  const [context, setContext] = useState<WireContext>()
  const [browsers, setBrowsers] = useState<readonly WireBrowser[]>([])
  const [live, setLive] = useState(false)
  const [error, setError] = useState<string>()
  const refreshNumber = useRef(0)

  const refresh = useCallback(async (): Promise<void> => {
    const number = ++refreshNumber.current
    try {
      const before = await api.state()
      const nextContext = await api.compile()
      const nextState = await api.state()
      const nextBrowsers = await api.browsers()
      if (number !== refreshNumber.current) return
      if (before.head !== nextState.head) return
      setState(nextState)
      setBrowsers(nextBrowsers)
      setContext(nextContext)
      setError(undefined)
    } catch (fault) {
      if (number === refreshNumber.current) setError(errorMessage(fault))
    }
  }, [api])

  useEffect(() => {
    void refresh()
    const Socket = globalThis.WebSocket
    if (Socket === undefined) return
    const socket = new Socket(api.events())
    socket.onopen = () => {
      setLive(true)
      void refresh()
    }
    socket.onmessage = (event) => {
      try {
        const notification = parseJson(String(event.data)) as Notification | StatePage
        if ("kind" in notification && notification.kind === "activity") setState((held) => ({ ...held, busy: notification.busy }))
        void refresh()
      } catch {
        void refresh()
      }
    }
    socket.onerror = () => setLive(false)
    socket.onclose = () => setLive(false)
    return () => socket.close()
  }, [api, refresh])

  const perform = useCallback(async (operation: () => Promise<void>): Promise<boolean> => {
    setError(undefined)
    try {
      await operation()
      return true
    } catch (fault) {
      setError(errorMessage(fault))
      return false
    } finally {
      await refresh()
    }
  }, [refresh])

  return {
    live,
    head: state.head,
    busy: state.busy,
    status: state.status,
    currentModel: state.model,
    models: state.models,
    context,
    browsers,
    error,
    data: (address) => api.data(address),
    send: (content) => perform(() => api.send(content)),
    report: (address, event) => perform(() => api.screenInput(address, { event }, AbortSignal.timeout(300_000))),
    resume: async () => { await perform(() => api.resume()) },
    interrupt: async () => { await perform(() => api.interrupt()) },
    selectModel: async (name) => { await perform(() => api.selectModel(name)) },
  }
}
