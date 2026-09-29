import type { Machine } from '../machine/machine.ts'
import { ServiceRefusal, type Services, type ServiceIO } from '../machine/services.ts'
import { isObject } from '../utils/object.ts'
import { Endpoint, type Recipient } from '../machine/endpoint.ts'
import type { Clock } from '../machine/control/clock.ts'
import type { Json } from '../machine/memory/value.ts'
import { JsonLines } from '../adapters/computer/json-lines.ts'
import { InvalidParams } from '../machine/control/tool-definition.ts'
import { validateMessage } from '../machine/ports/port.ts'

type Connection = {
  id: string
  service: string
  execution?: string
  io: ServiceIO
  lifetime: AbortController
  signal: AbortSignal
  done: Promise<void>
  endpoint?: Endpoint
  deadline?: number
  remaining?: number
}

// A connection owns observation, not the service or an execution budget. The
// sole durable inbox and acceptance receipts remain the execution's port.
export class ServiceConnections {
  readonly #machine: Machine
  readonly #services: Services
  readonly #target: string
  readonly #clock: Clock
  readonly #grants: readonly string[] | undefined
  readonly #connections = new Map<string, Connection>()
  readonly #errors = new Map<string, string>()
  #closed = false
  #opening: Promise<void> | undefined

  constructor(machine: Machine, services: Services, target: string, clock: Clock, grants?: readonly string[]) {
    this.#machine = machine; this.#services = services; this.#target = target; this.#clock = clock
    this.#grants = grants && Object.freeze([...grants])
  }

  open(): Promise<void> {
    return this.#opening ??= (async () => {
      // Host pipes cannot survive a lost owner. Accepted connection receipts
      // identify which live computations must learn that observation ended.
      let after = 0
      const receipts: {id: string; service: string; execution: string}[] = []
      for (;;) {
        const page = this.#machine.queries.list({ active: true, after, limit: 128 })
        for (const execution of page.items) for (const call of execution.calls) {
          if (call.target?.id !== this.#target || call.outcome?.status !== 'completed') continue
          const receipt = call.outcome.content
          if (!isObject(receipt) || receipt.connection !== call.id || typeof receipt.service !== 'string') continue
          if (receipt.recipient !== undefined) continue
          receipts.push({id: call.id, service: receipt.service, execution: execution.id})
        }
        if (!page.more) break
        after = page.cursor
      }
      for (const receipt of receipts) await this.#ended(receipt.id, receipt.service, receipt.execution)
    })()
  }

  async connect(service: string, callId: string, signal: AbortSignal, recipient?: Recipient): Promise<Json> {
    await this.open()
    signal.throwIfAborted()
    if (this.#closed) throw new ServiceRefusal('Service connections are closed')
    const execution = await this.#caller(callId)
    const caller = this.#machine.inspect(execution)
    let endpoint: Endpoint | undefined
    if (recipient !== undefined) {
      try {
        await this.authorize(recipient, callId)
        endpoint = new Endpoint(this.#machine, this.#clock, service, recipient)
      } catch (error) { throw new ServiceRefusal(error instanceof Error ? error.message : 'Invalid recipient') }
    } else if (!caller.target.port?.input) throw new ServiceRefusal('Service connection requires the caller input port')
    const { io, signal: source } = await this.#services.io(service)
    signal.throwIfAborted()
    if (this.#machine.inspect(execution).outcome) throw new ServiceRefusal('Service connection recipient has ended')
    if (this.#closed || [...this.#connections.values()].some(item => item.service === service)) throw new ServiceRefusal('Service output already has a consumer or connections are closed')
    if (this.#connections.size >= 8) throw new ServiceRefusal('Service connection capacity reached')
    const lifetime = new AbortController()
    const connection: Connection = { id: callId, service, execution, io, lifetime, signal: AbortSignal.any([lifetime.signal, source]), done: Promise.resolve(),
      deadline: caller.limits.deadline, remaining: caller.limits.calls, ...(endpoint ? {endpoint} : {}) }
    this.#connections.set(callId, connection)
    this.#errors.delete(service)
    connection.done = this.#receive(connection)
    return { connection: callId, service, executionId: execution, ...(recipient ? {recipient} : {}) }
  }

  async authorize(recipient: Recipient, callId: string): Promise<void> {
    const caller = this.#machine.inspect(await this.#caller(callId))
    new Endpoint(this.#machine, this.#clock, callId, recipient)
    const grants = this.#grants ?? caller.permissions
    if ('execution' in recipient) {
      const receiver = this.#machine.inspect(recipient.execution)
      const installation = this.#machine.installations.find(item => item.installation.exports.some(entry => entry.target === receiver.target.id))
      if (receiver.rootId !== caller.rootId && (!installation || receiver.permissions.filter(id => installation.installation.permissions.includes(id)).some(id => !grants.includes(id)))) throw new ServiceRefusal('Recipient execution is outside caller grants')
    } else {
      this.validate(recipient, grants)
    }
  }

  validate(recipient: Recipient, grants = this.#grants): void {
    new Endpoint(this.#machine, this.#clock, 'validation', recipient)
    if ('execution' in recipient) throw new ServiceRefusal('A service-owned recipient must be a finite installed export')
    const installation = this.#machine.installations.find(item => item.root === recipient.root)!.installation
    const entry = installation.exports.find(item => item.name === recipient.entry)!
    const denied = grants && entry.permissions.find(id => installation.permissions.includes(id) && !grants.includes(id))
    if (denied) throw new ServiceRefusal(`Recipient exceeds caller resource grants: ${denied}`)
  }

  // The process driver supplies an exact live handle for a recipient already
  // admitted in its service configuration. It never resurrects an old pipe or
  // extends a creating execution; each new request has its declared limits.
  attach(service: string, io: ServiceIO, source: AbortSignal, recipient: Recipient): void {
    this.validate(recipient)
    if (this.#closed || this.#connections.size >= 8 || [...this.#connections.values()].some(item => item.service === service)) throw new ServiceRefusal('Service output already has a consumer or connections are unavailable')
    const endpoint = new Endpoint(this.#machine, this.#clock, service, recipient)
    const lifetime = new AbortController()
    const connection: Connection = {id: service, service, io, lifetime, signal: AbortSignal.any([lifetime.signal, source]), endpoint, done: Promise.resolve()}
    this.#connections.set(service, connection)
    this.#errors.delete(service)
    connection.done = this.#receive(connection)
  }

  async write(connectionId: string, callId: string, chars: string, end: boolean, signal: AbortSignal): Promise<void> {
    const connection = this.#connections.get(connectionId)
    if (!connection || connection.execution !== await this.#caller(callId) || connection.signal.aborted) {
      throw new ServiceRefusal('Service connection is unavailable to this execution')
    }
    await connection.io.write(chars, end, AbortSignal.any([signal, connection.signal]))
  }

  observations(): Json {
    return { connections: [...this.#connections.values()].map(item => ({ connection: item.id, service: item.service, ...(item.execution ? {executionId: item.execution} : {}) })),
      errors: [...this.#errors].map(([service, error]) => ({service, error})) }
  }

  observe(service: string): Json {
    const error = this.#errors.get(service)
    return {connected: [...this.#connections.values()].some(item => item.service === service),
      ...(error ? {last_error: error.slice(0, 1024)} : {})}
  }

  async close(): Promise<void> {
    this.#closed = true
    const connections = [...this.#connections.values()]
    for (const connection of connections) connection.lifetime.abort()
    await Promise.all(connections.map(connection => connection.done))
  }

  async #caller(callId: string): Promise<string> {
    const accepted = await this.#machine.queries.atCall(callId), execution = this.#machine.inspect(accepted.id)
    const call = execution.calls.find(item => item.id === callId)
    if (!call?.dispatched || call.outcome || execution.outcome) throw new ServiceRefusal('Service IO requires an active admitted call')
    return execution.id
  }

  async #receive(connection: Connection): Promise<void> {
    const signal = connection.signal
    const check = () => {
      const recipient = connection.endpoint?.recipient
      const execution = recipient ? undefined : connection.execution
      if (execution && this.#machine.inspect(execution).outcome) connection.lifetime.abort()
    }
    let unwatch: (() => void) | undefined
    let failure: string | undefined
    const deadline = new AbortController()
    const timer = connection.deadline === undefined ? Promise.resolve() : this.#clock.wait(Math.max(1, connection.deadline - this.#clock.now()), AbortSignal.any([deadline.signal, signal]))
      .then(() => connection.lifetime.abort(), error => { if (!deadline.signal.aborted && !signal.aborted) { failure = String(error); connection.lifetime.abort() } })
    try {
      unwatch = this.#machine.watch(error => { if (error) connection.lifetime.abort(); else check() })
      check()
      if (connection.endpoint) { await this.#exchange(connection); return }
      while (!signal.aborted) {
        const output = await connection.io.read(signal)
        signal.throwIfAborted()
        await this.#machine.send(connection.execution!, { id: `${connection.id}:${output.cursor}${output.closed ? ':exit' : ''}`,
          content: { service: connection.service, connection: connection.id, output: output.content } })
        connection.io.acknowledge(output.cursor)
        if (output.closed) break
      }
    } catch (error) {
      if (!signal.aborted || error instanceof Error && error.name !== 'AbortError') failure = error instanceof Error ? error.message : 'Service IO failed'
    } finally {
      unwatch?.()
      deadline.abort()
      connection.lifetime.abort()
      await timer
      this.#connections.delete(connection.id)
      try { if (!connection.endpoint) await this.#ended(connection.id, connection.service, connection.execution!, failure) }
      catch (error) { failure ??= error instanceof Error ? error.message : 'Service disconnection could not be recorded' }
      if (failure) this.#errors.set(connection.service, failure)
    }
  }

  async #exchange(connection: Connection): Promise<void> {
    const endpoint = connection.endpoint!, signal = connection.signal
    const frames = new JsonLines(connection.io.bytes)
    let cursor: number | undefined
    const reply = (content: Json) => connection.io.write(JSON.stringify(content) + '\n', false, signal)
    const observe = async (executionId: string, id?: string) => {
      for await (const value of endpoint.observe(executionId, signal)) {
        if (isObject(value) && isObject(value.outcome) && value.outcome.status !== 'completed') {
          this.#errors.set(connection.service, `Recipient execution ${executionId} ended ${value.outcome.status}: ${JSON.stringify(value.outcome.content).slice(0, 1024)}`)
        }
        await reply({...value as Record<string, Json>, ...(id ? {id} : {})})
      }
    }
    // Outputs of a resident execution are independent messages, not assumed to
    // be one reply per input. Finite calls retain their request correlation.
    const output = 'execution' in endpoint.recipient ? observe(endpoint.recipient.execution) : undefined
    void output?.then(() => connection.lifetime.abort(), () => connection.lifetime.abort())
    try {
      while (!signal.aborted) {
        const page = await connection.io.read(signal, cursor)
        cursor = page.cursor
        if (!isObject(page.content) || typeof page.content.stdout !== 'string') throw new Error('Service does not provide a text stream')
        for (const message of frames.push(page.content.stdout)) {
          if (connection.remaining !== undefined && connection.remaining-- <= 0) throw new Error('Service connection request allowance exceeded')
          // Envelope rejection happens before admission. Preserve the sender's
          // scalar ID for correlation, but never coerce it into a valid identity.
          try { validateMessage(message, false) }
          catch (error) {
            const diagnostic = error instanceof Error ? error.message : 'Invalid port message'
            const id = isObject(message) && (typeof message.id === 'string' && message.id.length <= 256
              || typeof message.id === 'number' && Number.isFinite(message.id)) ? message.id as string | number : null
            this.#errors.set(connection.service, diagnostic)
            await reply({id, error: {code: -32600, message: diagnostic}})
            continue
          }
          let receipt
          try { receipt = await endpoint.accept(message) }
          catch (error) {
            if (!(error instanceof InvalidParams)) throw error
            this.#errors.set(connection.service, error.message)
            await reply({id: message.id, error: {code: -32602, message: error.message}})
            continue
          }
          this.#errors.delete(connection.service)
          await reply({id: message.id, accepted: receipt})
          if (!('execution' in endpoint.recipient)) await observe(receipt.executionId, message.id)
        }
        // Retain raw pages containing an incomplete frame until its admission.
        if (!frames.pending) connection.io.acknowledge(cursor)
        if (page.closed) {
          frames.end()
          return
        }
      }
    } finally { connection.lifetime.abort(); await output }
  }

  async #ended(id: string, service: string, execution: string, error?: string): Promise<void> {
    if (!this.#machine.available) return
    const view = this.#machine.inspect(execution), messageId = `${id}:closed`
    if (view.outcome || view.ports[execution]?.records.some(record => record.id === messageId && record.direction === 'input')) return
    await this.#machine.send(execution, { id: messageId, content: { service, connection: id, closed: true,
      ...(error ? {error} : {}) } })
  }
}
