import type { Machine } from './machine.ts'
import type { Clock } from './control/clock.ts'
import type { Limits } from './control/limits.ts'
import { validateLimits } from './control/limits.ts'
import { address, immutable, type Json } from './memory/value.ts'
import { validateMessage, type Message } from './ports/port.ts'
import { hasKeys, isObject } from '../utils/object.ts'
import type { Schema } from './control/tool-definition.ts'

export const recipientSchema: Schema = {type: 'object', properties: {
  execution: {type: 'string'}, root: {type: 'string'}, entry: {type: 'string'},
  limits: {type: 'object', properties: {
    calls: {type: 'integer', minimum: 0, maximum: 1024}, steps: {type: 'integer', minimum: 1, maximum: 3072},
    concurrency: {type: 'integer', minimum: 1, maximum: 8}, timeout: {type: 'integer', minimum: 1, maximum: 3600000},
  }, required: ['calls', 'steps', 'concurrency', 'timeout'], additionalProperties: false},
}, additionalProperties: false}

export type Recipient = Readonly<{ execution: string }> | Readonly<{
  root: string
  entry: string
  limits: Omit<Limits, 'deadline'> & { timeout: number }
}>

// Routing chooses an existing execution or a fresh invocation. Context policy,
// computation, input receipts and outcomes remain owned by their existing layers.
export class Endpoint {
  // Identifies native invocations admitted through this routing boundary.
  // Recognition is not authority; inspectors must still check retained grants.
  static isRequest(requestId: string | undefined): boolean {
    return /^input:[a-f0-9]{32}:[a-f0-9]{64}$/.test(requestId ?? '')
  }
  readonly #machine: Machine
  readonly #clock: Clock
  readonly #scope: string
  readonly #target: string
  readonly recipient: Recipient

  constructor(machine: Machine, clock: Clock, scope: string, recipient: Recipient) {
    if (!isObject(recipient) || !hasKeys(recipient, 'execution' in recipient ? ['execution'] : ['root', 'entry', 'limits'])) throw new Error('Choose an execution or an installed export recipient')
    this.#machine = machine; this.#clock = clock; this.#scope = `input:${address(scope).slice(7, 39)}:`
    this.recipient = immutable(recipient)
    if ('execution' in recipient) {
      const target = machine.inspect(recipient.execution)
      if (!target.target.port?.input || target.outcome) throw new Error('Recipient requires an open input port')
      this.#target = target.target.id
    } else {
      const installation = machine.installations.find(item => item.root === recipient.root)
      if (!installation) throw new Error(`Recipient root is not prepared: ${recipient.root}. Bind the composition before connecting an export.`)
      if (!installation.available) throw new Error(`Recipient binding is unavailable: ${recipient.root}. ${installation.reason ?? 'Inspect its required resources.'}`)
      const entry = installation?.installation.exports.find(item => item.name === recipient.entry)
      if (!entry) throw new Error(`Recipient export is unavailable: ${recipient.entry} is not exported by prepared root ${recipient.root}. Inspect that exact composition's exports.`)
      this.#target = entry.target
      validateLimits({...recipient.limits, deadline: recipient.limits.timeout}, 0)
    }
  }

  async accept(message: Message): Promise<Readonly<{ executionId: string; sequence?: number }>> {
    validateMessage(message, false)
    const id = this.#scope + address(message.id).slice(7)
    const target = this.recipient
    if ('execution' in target) return {executionId: target.execution,
      sequence: await this.#machine.send(target.execution, {id, content: message.content})}
    const {timeout, ...limits} = target.limits
    return {executionId: await this.#machine.startInstalled(target.root, target.entry, message.content,
      {...limits, deadline: this.#clock.now() + timeout}, id)}
  }

  // An observer can detach without cancelling work. It never chooses what
  // counts as an application reply or converts output into model context.
  async *observe(executionId: string, signal: AbortSignal): AsyncGenerator<Json> {
    const execution = this.#machine.inspect(executionId)
    if (execution.target.id !== this.#target || ('execution' in this.recipient ? executionId !== this.recipient.execution
      : !execution.requestId?.startsWith(this.#scope))) throw new Error('Execution is outside this endpoint')
    if (execution.target.port?.output) {
      for await (const page of this.#machine.subscribe(executionId, {signal})) {
        for (const record of page.records) if (record.direction === 'output') yield {executionId, sequence: record.sequence, kind: record.kind, content: record.content}
        if (page.outcome && !page.more) yield {executionId, outcome: page.outcome}
      }
    } else {
      for (;;) {
        signal.throwIfAborted()
        const lifetime = new AbortController()
        const changed = Promise.withResolvers<void>()
        const unwatch = this.#machine.watch(error => error ? changed.reject(error) : changed.resolve())
        let outcome = null
        try {
          const view = this.#machine.inspect(executionId)
          outcome = view.outcome
          if (!outcome) {
            const remaining = view.limits.deadline - this.#clock.now()
            if (remaining <= 0) throw new Error('Execution deadline reached before an outcome was observed')
            await Promise.race([changed.promise, this.#clock.wait(remaining, AbortSignal.any([signal, lifetime.signal]))])
          }
        } finally { unwatch(); lifetime.abort() }
        if (outcome) { yield {executionId, outcome}; return }
      }
    }
  }
}
