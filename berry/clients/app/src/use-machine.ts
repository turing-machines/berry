import { resultBindings } from "./bindings.ts"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { Notification, TracePage, WireStreamEvent, WireBlock } from "../../../server/wire.ts"
import type { Activity, Transient } from "./activity.ts"
import { activityOf, transientOf } from "./activity.ts"
import { Api, FaultError, type MediaRef } from "./api.ts"
import { NotificationConnection, RefreshPump } from "./notifications.ts"

/**
 * The machine handle: one Api, one notification wire, one trace page. Every memory
 * notification re-reads the page through a level-triggered pump. The machine is
 * the only truth — no optimistic mirrors anywhere.
 */

export type MachineHandle = Readonly<{
  api: Api
  live: boolean
  page: TracePage | undefined
  /** The page's descriptors keyed by address — the one lookup every
   * gallery and pane draws through, derived here once per page. */
  descriptors: ReadonlyMap<string, WireBlock>
  /** THE NAME TABLE an address wears: the label the window binds it under
   * (the page's own reverse table), else the label the result that
   * introduced it declared — a name the window dropped as ambiguous (two
   * writes of one path) is still the value's own name for the eye. */
  names: Readonly<{ [address: string]: string }>
  /** The block the glass holds for an address: the page's descriptor, or
   * one read lazily through `resolve`; absent until then. */
  blockOf: (address: string) => WireBlock | undefined
  /** THE LAZY READ: an address the page did not serve is read once
   * through GET /memory and held; an address the record does not hold
   * resolves to nothing and stays a spelling. */
  resolve: (address: string) => Promise<WireBlock | undefined>
  diagnostic: string | undefined
  clearDiagnostic: () => void
  /** The model answering now — the machine's own fact from the page. */
  currentModel: string
  /** The catalog the operator may move the machine onto — the page's fact;
   * empty when the assembly is fixed. */
  models: readonly string[]
  /** Move the machine onto a catalog entry: the record states the
   * selection, the page re-reads it — no local echo of the choice. */
  selectModel: (name: string) => Promise<void>
  /** Whether the machine's seed admits installation — the page's fact. */
  installable: boolean
  /** Bind one Tree under a label in the namespace: the record states the
   * reseed, the page re-reads it — no local echo. */
  install: (label: string, tree: string) => Promise<void>
  /** THE RESOURCE PAGE — the declared table and the fold's spend, the
   * page's own fact; absent while the register file is invalid. */
  resources: TracePage["resources"] | undefined
  /** Raise the contract: a fresh declaration with the given numbers — the
   * record states it, the page re-reads it — no local echo. */
  declareResources: (update: Readonly<Record<string, number | null>>) => Promise<void>
  /** THE ACTIVITY (activity.ts): what the machine is doing now — one
   * derivation from the page (Memory's truth) and the transient (the
   * cycle in flight); provisional where the transient is, exact where the
   * memory is. Every gauge draws through here. */
  activity: Activity
  send: (text: string, attachments?: readonly MediaRef[]) => Promise<boolean>
  /** An act on the one door: an `{event}` husk is the human speaking
   * through the presented control, a `{fault}` husk is the frame's
   * report of a page's death — the trace records either, the fold
   * answers events. */
  act: (view: Readonly<{ source: string; slot: number }>, report: Readonly<{ event: unknown }> | Readonly<{ fault: unknown }>) => void
  interrupt: () => Promise<void>
}>

export const useMachine = (serverUrl: string): MachineHandle => {
  const api = useMemo(() => new Api(serverUrl), [serverUrl])
  const [live, setLive] = useState(false)
  const [page, setPage] = useState<TracePage>()
  const [diagnostic, setDiagnostic] = useState<string>()
  // A command receipt is newer than every projection read already in flight.
  // This is an acceptance fence, not another account of machine state (§13).
  const projection = useRef(0)

  const refresh = useMemo(
    () =>
      new RefreshPump(async () => {
        const revision = projection.current
        const read = await api.trace()
        if (revision === projection.current) setPage(read)
      }),
    [api],
  )

  useEffect(() => {
    projection.current += 1
    setPage(undefined)
    setDiagnostic(undefined)
    refresh.wake()
    const connection = new NotificationConnection(
      api.eventsUrl(),
      (notification: Notification) => {
        if (notification.kind === "memory" || notification.kind === "activity") refresh.wake()
      },
      (isLive) => {
        setLive(isLive)
        if (isLive) refresh.wake() // the wire returned: the page may be stale
      },
    )
    connection.open()
    return () => connection.dispose()
  }, [api, refresh])

  // the stream endpoint: server-sent events where the platform has them;
  // a native client without EventSource sees Memory's truth alone
  const [transient, setTransient] = useState<Transient>()
  useEffect(() => {
    const Source = (globalThis as { EventSource?: typeof EventSource }).EventSource
    if (Source === undefined) return
    const source = new Source(api.streamUrl())
    source.onmessage = (event: MessageEvent) => {
      let notification: WireStreamEvent
      try {
        notification = JSON.parse(String(event.data)) as WireStreamEvent
      } catch {
        return
      }
      setTransient((held) => transientOf(held, notification))
    }
    return () => source.close()
  }, [api])
  // the transient dies with the record: a page whose tip moved past the
  // transient's turn carries the words themselves
  useEffect(() => {
    if (page !== undefined && transient !== undefined && page.tip !== transient.turn) setTransient(undefined)
  }, [page, transient])
  const activity = useMemo(() => activityOf(page, transient), [page, transient])
  const descriptors = useMemo(() => new Map((page?.descriptors ?? []).map((block) => [block.id, block])), [page])
  const names = useMemo((): Readonly<{ [address: string]: string }> => {
    if (page === undefined) return {}
    const declared: { [address: string]: string } = {}
    for (const block of page.trace) {
      if (block.body.kind !== "result") continue
      for (const binding of resultBindings(block.body.content)) declared[binding.block] = binding.name
    }
    return { ...declared, ...page.names }
  }, [page])
  const [resolved, setResolved] = useState<ReadonlyMap<string, WireBlock>>(() => new Map())
  const pending = useRef(new Set<string>())
  const blockOf = useCallback((address: string): WireBlock | undefined => descriptors.get(address) ?? resolved.get(address), [descriptors, resolved])
  const resolve = useCallback(async (address: string): Promise<WireBlock | undefined> => {
    const held = descriptors.get(address) ?? resolved.get(address)
    if (held !== undefined || pending.current.has(address)) return held
    pending.current.add(address)
    try {
      const entry = await api.memory(address)
      if (entry.kind !== "block") return undefined
      setResolved((prior) => new Map(prior).set(address, entry.block))
      return entry.block
    } catch {
      return undefined // an address the record does not hold stays a spelling
    } finally {
      pending.current.delete(address)
    }
  }, [api, descriptors, resolved])
  const currentModel = page?.model ?? "…"

  const diagnose = (error: unknown): void => {
    setDiagnostic(error instanceof FaultError ? error.message : String(error))
  }

  return {
    api,
    live,
    page,
    descriptors,
    names,
    blockOf,
    resolve,
    diagnostic,
    clearDiagnostic: () => setDiagnostic(undefined),
    currentModel,
    models: page?.models ?? [],
    selectModel: async (name) => {
      try {
        const receipt = await api.selectModel(name)
        projection.current += 1
        setPage(receipt)
      } catch (error) {
        diagnose(error)
      }
    },
    installable: page?.install ?? false,
    install: async (label, tree) => {
      try {
        const receipt = await api.install(label, tree)
        projection.current += 1
        setPage(receipt)
      } catch (error) {
        diagnose(error)
      }
    },
    resources: page?.resources,
    declareResources: async (update) => {
      try {
        const receipt = await api.declareResources(update)
        projection.current += 1
        setPage(receipt)
      } catch (error) {
        diagnose(error)
      }
    },
    activity,
    send: async (text, attachments) => {
      try {
        await api.send(text, attachments)
        return true
      } catch (error) {
        diagnose(error)
        return false
      }
    },
    act: (view, report) => {
      void api.act(view, report).catch((error: unknown) => diagnose(error))
    },
    interrupt: async () => {
      try {
        const receipt = await api.interrupt()
        projection.current += 1
        setPage(receipt)
      } catch (error) {
        diagnose(error)
      } finally {
        setTransient(undefined)
        // The receipt is sufficient. This trailing read heals a response lost
        // after the server performed the transition (§13).
        refresh.wake()
      }
    },
  }
}
