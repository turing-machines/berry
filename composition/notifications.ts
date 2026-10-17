import type {Machine} from '../machine/machine.ts'
import type {Clock} from '../machine/control/clock.ts'
import type {Binding} from '../machine/control/step.ts'
import type {ToolResult} from '../machine/control/tool.ts'
import {validateInput, type ToolDefinition} from '../machine/control/tool-definition.ts'
import {address, immutable} from '../machine/memory/value.ts'
import type {HostChannel} from '../server/channel.ts'
import {isObject} from '../utils/object.ts'

type Notice = {id: string; title: string; text: string; createdAt: number; execution: string; call: string;
  dismissed: boolean; presentation: 'pending' | 'claimed'}
const namespace = 'notifications'
const definition: ToolDefinition = immutable({name: "machine.notification.publish", description: 'Publish an exact title and text in the user notification feed without generation or input to an agent. The receipt proves durable publication, not that the person saw it. A connected supported client may request one OS presentation attempt. To remind later, schedule an ordinary export that calls machine.notification.publish; this Tool has no timer and never runs a model.',
  input: {type: 'object', properties: {title: {type: 'string'}, text: {type: 'string'}}, required: ['title', 'text'], additionalProperties: false}, output: {type: 'object'}})

// Presentation facts use State, while recurrence remains exclusively Schedules.
// Notification text is immutable. Dismissal and OS-attempt claims are separate
// user/client observations, never synthetic assistant output or model input.
export class Notifications {
  readonly binding: Binding
  readonly resource: HostChannel
  #tail: Promise<unknown> = Promise.resolve()
  #queued = 0
  constructor(machine: Machine, clock: Clock) {
    const state = machine.state!
    const receipt = (notice: Notice): ToolResult => ({isError: false, content: {id: notice.id, published: true, seen: 'unconfirmed'}})
    this.binding = {id: definition.name, version: address({implementation: 'notifications-v1', definition}), tool: {definition,
      execute: async (input, call) => {
        validateInput(definition, input)
        const {title, text} = input as {title: string; text: string}
        if (!title.trim() || title.length > 128 || !text.trim() || text.length > 8192)
          return {isError: true, content: {error: 'Notification requires a title of 1..128 characters and text of 1..8192 characters'}}
        return this.#serial(async () => {
          call.signal.throwIfAborted()
          const id = address(call.id), prior = await state.get(namespace, id)
          if (prior.value !== null) {
            const held = prior.value as Notice
            if (held.title !== title || held.text !== text) throw new Error('Notification call identity already names different text')
            return receipt(held)
          }
          const accepted = await machine.queries.atCall(call.id), view = machine.inspect(accepted.id)
          const active = view.calls.find(item => item.id === call.id)
          if (!active?.dispatched || active.outcome || view.outcome) throw new Error('Notification requires an active admitted call')
          const index = await state.get(namespace, 'index'), ids = (index.value as string[] | null) ?? []
          const retained: string[] = []
          for (const old of ids) {
            const held = (await state.get(namespace, old)).value as Notice | null
            if (!held || held.id !== old) throw new Error('Notification index has missing content')
            if (!held.dismissed) retained.push(old)
          }
          if (retained.length >= 128) return {isError: true, content: {error: 'Notification feed has 128 unread items; dismiss existing items before publishing more'}}
          const notice: Notice = {id, title, text, createdAt: clock.now(), execution: view.id, call: call.id, dismissed: false, presentation: 'pending'}
          await state.setBatch([{namespace, key: id, version: 0, value: notice},
            {namespace, key: 'index', version: index.version, value: [...retained, id]}], call.signal)
          return receipt(notice)
        })
      },
      recover: async (_, call) => {const held = await state.get(namespace, address(call.id)); return held.value ? receipt(held.value as Notice) : undefined},
    }}
    this.resource = {name: 'notifications',
      read: async signal => {
        signal.throwIfAborted()
        const index = await state.get(namespace, 'index'), ids = (index.value as string[] | null) ?? []
        return {items: await Promise.all(ids.map(async id => (await state.get(namespace, id)).value))}
      },
      send: async (input, signal) => {
        input = immutable(input)
        return this.#serial(async () => {
          signal.throwIfAborted()
          if (!isObject(input) || Object.keys(input).some(key => !['id', 'action'].includes(key))
            || typeof input.id !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(input.id) || !['dismiss', 'claim'].includes(String(input.action))) throw new Error('Expected notification id and action:dismiss|claim')
          const held = await state.get(namespace, input.id)
          if (!held.value) throw new Error('Unknown notification')
          const notice = held.value as Notice
          if (input.action === 'claim' && (notice.dismissed || notice.presentation === 'claimed')) return {claimed: false}
          await state.set(namespace, input.id, held.version, {...notice, ...(input.action === 'dismiss' ? {dismissed: true} : {presentation: 'claimed'})}, signal)
          return input.action === 'dismiss' ? {dismissed: true} : {claimed: true, title: notice.title, text: notice.text}
        })
      },
      subscribe: async function* (signal) {while (!signal.aborted) {yield await this.read(signal); await clock.wait(1000, signal)}},
    }
  }
  #serial<T>(operation: () => Promise<T>): Promise<T> {
    if (this.#queued >= 64) return Promise.reject(new Error('Notification admission capacity reached'))
    this.#queued++
    const result = this.#tail.then(operation)
    this.#tail = result.finally(() => {this.#queued--}).catch(() => {})
    return result
  }
}
