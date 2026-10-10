import type { CallRequest, Step } from '../../machine/control/step.ts'
import type { ReplayInput } from './input.ts'
import type { Outcome, callReceipt } from '../../machine/control/call.ts'
import type { Json } from '../../machine/memory/value.ts'
import type { CodeOptions } from '../../machine/code.ts'

// Evaluated inside the guest. Only the adapter owns replay envelopes; authored
// functions receive invocation input, scoped tools and explicit interaction IO.
export function replay(input: ReplayInput, options: CodeOptions, encode: (value: unknown) => string, digest: (text: string) => string,
  accepted: typeof callReceipt) {
  type Event = {call: number} | {accepted: number} | {message: ReplayInput['messages'][number]} | {notification: NonNullable<ReplayInput['notifications']>[number]}
  type State = {requests: string[]; events: Event[]; updates: string[]}
  const saved = input.state as State | null
  const requests: CallRequest[] = [], pending: {resolve(value: unknown): void; reject(value: unknown): void}[] = []
  const requestHashes: string[] = [], updateHashes: string[] = []
  const events = [...(saved?.events ?? [])], updates: NonNullable<Step['updates']>[number][] = []
  const receivers: ((value: unknown) => void)[] = [], consumed: string[] = [], observed: string[] = []
  const admissions: {resolve(value: unknown): void; reject(value: unknown): void; promise: Promise<unknown>}[] = []
  const receipts = new WeakMap<object, number>(), failures = new WeakMap<object, Outcome>()
  const clone = (value: unknown): Json => JSON.parse(encode(value))
  let result: Outcome | undefined, thrown: unknown, failed = false, diverged = false
  if ((saved?.requests.length ?? 0) !== input.calls.length) throw new Error('Code replay call history does not match retained state')
  for (let index = 0; index < input.calls.length; index++) {
    if (!events.some(event => 'accepted' in event && event.accepted === index)) events.push({accepted: index})
  }
  for (const item of input.results) {
    const index = input.calls.findIndex(call => call.id === item.id)
    if (index < 0 || events.some(event => 'call' in event && event.call === index)) throw new Error('Invalid code replay result')
    events.push({call: index})
  }
  const tools = new Proxy(Object.create(null), {get(target, name) {
    if (typeof name === 'string' && !Object.hasOwn(target, name)) {
      throw new Error('Tool ' + JSON.stringify(name) + ' is not declared for this routine. Declare it in tools and bind it through the composition. Available tools: ' + JSON.stringify(options.tools ?? []))
    }
    return Reflect.get(target, name)
  }})
  for (const name of options.tools ?? []) Object.defineProperty(tools, name, {enumerable: true, value: (args?: unknown) => {
    const encoded = encode({target: name, ...(args === undefined ? {} : {args})})
    const request = JSON.parse(encoded) as CallRequest, fingerprint = digest(encoded)
    const index = requests.length, previous = saved?.requests[index]
    if (previous && previous !== fingerprint) {
      diverged = true
      throw new Error('Code replay changed a previously accepted call at index ' + index)
    }
    requests.push(request)
    requestHashes.push(fingerprint)
    let resolve!: (value: unknown) => void, reject!: (value: unknown) => void
    const admission = new Promise((ok, fail) => {resolve = ok; reject = fail})
    void admission.catch(() => {})
    admissions.push({resolve, reject, promise: admission})
    const promise = new Promise((resolve, reject) => pending.push({resolve, reject}))
    receipts.set(promise, index)
    return promise
  }})
  Object.freeze(tools)
  const context = Object.freeze({
    ...(options.catalog ? {catalog:()=>clone(options.catalog)} : {}),
    receipt(promise: object) {
      const index = receipts.get(promise)
      if (index === undefined) throw new Error('Receipt requires a tool Promise from this execution')
      return admissions[index]!.promise
    },
    receive() {
      if (!options.port?.input && !input.inherited) throw new Error('Routine has no input port or inherited call')
      return new Promise(resolve => receivers.push(resolve))
    },
    emit(content: unknown, kind: 'message' | 'progress' = 'message') {
      if (!options.port?.output) throw new Error('Routine has no output port')
      if (kind !== 'message' && kind !== 'progress') throw new Error('Invalid publication kind')
      const encoded = encode({kind, content}), fingerprint = digest(encoded)
      const update = JSON.parse(encoded), previous = saved?.updates[updates.length]
      if (previous && previous !== fingerprint) {
        diverged = true
        throw new Error('Code replay changed a previously accepted publication')
      }
      updates.push(update as NonNullable<Step['updates']>[number])
      updateHashes.push(fingerprint)
    },
  })
  return {
    start(main: (argument: unknown, tools: object, context: object) => unknown) {
      Promise.resolve().then(() => main(input.input === undefined ? undefined : clone(input.input), tools, context)).then(value => {
        result = {status: 'completed', content: clone(value)}
      }).catch(error => { thrown = error; failed = true })
    },
    settle(event: Event) {
      if ('accepted' in event) {
        const call = input.calls[event.accepted], admission = admissions[event.accepted]
        if (!call || !admission) throw new Error('Code replay diverged before recorded call admission ' + event.accepted)
        try { admission.resolve(clone(accepted(call).content)) }
        catch (error) { admission.reject(error) }
        return
      }
      if ('notification' in event) {
        const receiver = receivers.shift()
        if (!receiver) throw new Error('Code replay diverged before a call completion')
        receiver(clone({id: event.notification.id, content: {type: 'call.completed', outcome: event.notification.outcome}}))
        return
      }
      if ('message' in event) {
        const receiver = receivers.shift()
        if (!receiver) throw new Error('Code replay diverged before a recorded port message')
        receiver(clone(event.message))
        return
      }
      const index = event.call, deferred = pending[index], outcome = input.calls[index]?.outcome
      if (!deferred || !outcome) throw new Error('Code replay diverged before recorded call result ' + index)
      if (outcome.status === 'completed') deferred.resolve(clone(outcome.content))
      else {
        const error = Object.assign(new Error('Call ' + requests[index]!.target + ' ended ' + outcome.status), {outcome: clone(outcome)})
        failures.set(error, outcome)
        deferred.reject(error)
      }
    },
    order: events,
    deliver() {
      const notification = input.notifications?.find(item => !observed.includes(item.id))
      if (receivers.length && notification) {
        observed.push(notification.id)
        events.push({notification})
        receivers.shift()!(clone({id: notification.id, content: {type: 'call.completed', outcome: notification.outcome}}))
        return true
      }
      const message = input.messages[consumed.length]
      if (!message || !receivers.length) return false
      consumed.push(message.id)
      events.push({message: clone(message) as ReplayInput['messages'][number]})
      receivers.shift()!(clone(message))
      return true
    },
    finish(): Step {
      if (diverged || requests.length < input.calls.length || updates.length < (saved?.updates.length ?? 0)) throw new Error('Code replay changed previously accepted effects')
      const calls = requests.slice(input.calls.length)
      const open = calls.length > 0 || input.calls.some(call => !call.outcome) || input.pending
      const transfer = options.continuation && !calls.length && input.calls.every(call => call.outcome || call.async)
      if (failed && !open) {
        if (thrown !== null && typeof thrown === 'object' && failures.has(thrown)) result = failures.get(thrown)
        else throw thrown
      }
      const wait = receivers.length > 0 && !result
      if (!open && !result && !wait) throw new Error('Code is waiting on a Promise with no machine call or input port')
      return {state: {requests: requestHashes, events, updates: updateHashes},
        consume: [...input.results.map(item => item.id), ...observed], calls, ...(options.port?.input ? {consumeMessages: consumed} : {}),
        ...(calls.length ? {again: true} : {}),
        ...(options.port?.output ? {updates: updates.slice(saved?.updates.length ?? 0)} : {}),
        ...(wait && options.port?.input ? {wait: true} : {}), ...((!open || transfer) && result ? {result} : {})}
    },
  }
}
