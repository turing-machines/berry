import { useContext, useEffect, useRef } from "react"
import type { WireConversation, WireInputPart } from "../../../server/wire.ts"
import { usePresentationSnapshot, useWorkspacePresentation } from "./presentation-context"
import { CustomerContext, productEvent } from "./customer-panel"
import type { MachineHandle } from "./use-machine.ts"
import { draftUri } from "./pick-attachments.ts"

/** Local intent becomes a graph message only when its delivery identity is acknowledged. */
export function useOutbox(machine: MachineHandle, enabled: boolean) {
  const customer = useContext(CustomerContext)
  const store = useWorkspacePresentation()
  const state = usePresentationSnapshot(store)
  const active = useRef(false)
  const send = useRef(machine.send)
  send.current = machine.send
  const received = new Set(machine.conversation?.messages.flatMap(message => message.inputId === undefined ? [] : [message.inputId]) ?? [])
  const outbox = enabled ? state.outbox.filter(message => !received.has(message.id)) : []
  useEffect(() => { if (enabled) store?.acknowledge(received) }, [enabled, store, machine.conversation])
  useEffect(() => {
    if (!enabled || !store || !state.ready || state.locked || active.current) return
    const message = state.outbox.find(message => message.status === "queued")
    if (!message) return
    const done = store.begin()
    if (!done) return
    active.current = true
    const generation = state.generation
    store.outgoing(message.id, { status: "sending" })
    void (async () => {
      try {
        // Persist the identity and bytes before dispatch. A crash can then retry the same input safely.
        await store.flush()
        if (generation !== store.snapshot().generation) return
        const content: WireInputPart[] = [
          ...(message.draft.text ? [{ kind: "text" as const, text: message.draft.text }] : []),
          ...message.draft.attachments.map(file => ({ kind: "data" as const, ...file })),
        ]
        const receipt = await send.current(content, message.id)
        if (generation === store.snapshot().generation) { store.outgoing(message.id, { status: "accepted", receipt }); productEvent(customer, "task_started", message.id) }
      } catch {
        if (generation === store.snapshot().generation) store.outgoing(message.id, { status: "failed" })
      } finally {
        active.current = false
        done()
        await store.flush().catch(() => {})
      }
    })()
  }, [enabled, store, state])
  const messages: WireConversation["messages"] = outbox.map(message => ({
    role: "user", id: message.id, inputId: message.id, time: message.time,
    content: [
      ...(message.draft.text ? [{ kind: "text" as const, text: message.draft.text }] : []),
      ...message.draft.attachments.map((file, index) => ({ kind: "data" as const, address: `${message.id}/${index}`, name: file.name, mediaType: file.mediaType })),
    ],
  }))
  return {
    messages,
    delivery: (id: string) => {
      const message = outbox.find(message => message.id === id)
      return message === undefined ? undefined : {
        status: message.status,
        retry: () => store?.outgoing(id, { status: "queued" }),
        discard: () => store?.outgoing(id, undefined),
      }
    },
    source: (address: string) => {
      for (const message of outbox) for (const [index, file] of message.draft.attachments.entries()) {
        if (address === `${message.id}/${index}`) return draftUri(file)
      }
      return machine.data(address)
    },
  }
}
