import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { Notification, TracePage, WireContext, WireInputPart } from "../../../server/wire.ts"
import { Api } from "./api.ts"

export type MachineHandle = Readonly<{
  live: boolean
  head: string
  busy: boolean
  terminal: boolean
  context: WireContext | undefined
  error: string | undefined
  data(address: string): string
  send(content: readonly WireInputPart[]): Promise<void>
  resume(): Promise<void>
  interrupt(): Promise<void>
}>

const empty: TracePage = { head: "", busy: false, terminal: false }

export const useMachine = (url: string): MachineHandle => {
  const api = useMemo(() => new Api(url), [url])
  const [trace, setTrace] = useState<TracePage>(empty)
  const [context, setContext] = useState<WireContext>()
  const [live, setLive] = useState(false)
  const [error, setError] = useState<string>()
  const refreshNumber = useRef(0)

  const refresh = useCallback(async (): Promise<void> => {
    const number = ++refreshNumber.current
    try {
      const before = await api.trace()
      const nextContext = await api.compile()
      const nextTrace = await api.trace()
      if (number !== refreshNumber.current) return
      if (before.head !== nextTrace.head) return
      setTrace(nextTrace)
      setContext(nextContext)
      setError(undefined)
    } catch (fault) {
      if (number === refreshNumber.current) setError(fault instanceof Error ? fault.message : String(fault))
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
        const notification = JSON.parse(String(event.data)) as Notification | TracePage
        if ("kind" in notification && notification.kind === "activity") setTrace((held) => ({ ...held, busy: notification.busy }))
        void refresh()
      } catch {
        void refresh()
      }
    }
    socket.onerror = () => setLive(false)
    socket.onclose = () => setLive(false)
    return () => socket.close()
  }, [api, refresh])

  const perform = useCallback(async (operation: () => Promise<void>): Promise<void> => {
    setError(undefined)
    try {
      await operation()
    } catch (fault) {
      setError(fault instanceof Error ? fault.message : String(fault))
    } finally {
      await refresh()
    }
  }, [refresh])

  return {
    live,
    head: trace.head,
    busy: trace.busy,
    terminal: trace.terminal,
    context,
    error,
    data: (address) => api.data(address),
    send: (content) => perform(() => api.send(content)),
    resume: () => perform(() => api.resume()),
    interrupt: () => perform(() => api.interrupt()),
  }
}
