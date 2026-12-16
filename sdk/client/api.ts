import {delay} from '../../adapters/clock/delay.ts'
import {HistorySnapshot} from '../../runtime/control/history-snapshot.ts'
import type {PortObservation} from '../../runtime/control/session/output.ts'
import {ApiError, responseFailure, streamFailure, transportFailure} from '../../adapters/http/problem.ts'
import {readEvents} from '../../adapters/http/events.ts'
import {routes, routePath, sessionPortHeader, type RouteId} from '../../server/routes.ts'
import {admission, runtimeIdentity, observation, receipt, sessionEvent, sessionPage, historyPage, searchResult, type Admission, type SessionConfiguration, type SessionConfigureRequest, type SessionEvent, type SessionModelsView, type SessionObservation} from '../../server/protocol.ts'
import type {StartSession, ForkSession, SessionInput} from '../../runtime/control/access.ts'
import type {SessionQuery, SessionPage} from '../../runtime/control/session-page.ts'
import type {HistoryPage, HistoryPageOptions} from '../../runtime/control/history-page.ts'
import type {SearchQuery} from '../../runtime/control/history-search.ts'
import type {ContentQuery} from '../../runtime/control/history-entry.ts'
import type {Receipt} from '../../runtime/history/receipt.ts'
import type {Value} from '../../runtime/memory/value.ts'
import {connection, defaultResponseBytes, viewAddress, type Connection} from './connection.ts'

export type FileUpload = Readonly<{at: string; filename: string; body: Blob; bytes?: number; sha256?: string}>

export function uploadMetadata({at, filename, body, bytes = body.size, sha256}: FileUpload) {
  return {at, filename, mediaType: body.type || 'application/octet-stream', bytes, ...(sha256 !== undefined && {sha256})}
}

// An already identified wire command can be redelivered by its durable producer.
// Ordinary SDK callers submit only the operation's inputs.
type Submission<T extends {requestId: string}> = Omit<T, 'requestId'> & {requestId?: string}

type Payload = Readonly<{body: BodyInit; contentType?: string; duplex?: 'half'}>

// A run can open its reader later. Encode the command now and let Blob/FormData
// stream the selected files when the transport opens.
function requestBody(command: unknown, files: readonly FileUpload[] = []): Payload | undefined {
  if (!files.length) return command === undefined ? undefined : {body: JSON.stringify(command), contentType: 'application/json'}
  const form = new FormData()
  form.append('command', JSON.stringify({command, files: files.map(uploadMetadata)}))
  for (const [index, file] of files.entries()) form.append(String(index), file.body, file.filename)
  if (files.every(file => file.bytes === undefined || file.bytes === file.body.size)) return {body: form}
  // The multipart encoder still owns boundaries and escaping. Stream its bytes
  // when the platform cannot calculate Content-Length from the supplied Blobs.
  const encoded = new Response(form)
  return {body: encoded.body!, contentType: encoded.headers.get('content-type')!, duplex: 'half'}
}

// One scoped HTTP client. The caller supplies the time limit.
// Disposal aborts its transports; accepted sessions retain their runtime owner.
export class Berry {
  readonly #connection: Connection
  readonly #send: typeof fetch
  readonly #stop = new AbortController()
  readonly #bytes: number

  constructor(options: Connection, responseBytes = defaultResponseBytes, send = fetch) {
    if (!Number.isSafeInteger(responseBytes) || responseBytes < 1) throw new Error('Invalid response capacity')
    this.#connection = connection(options)
    this.#bytes = responseBytes
    this.#send = send
  }

  get url(): string {return this.#connection.url}

  dispose(): void {this.#stop.abort()}

  startSession(command: Submission<StartSession<readonly FileUpload[]>>, signal: AbortSignal): Promise<Admission>
  startSession(command: Submission<StartSession<readonly FileUpload[]>>, signal: AbortSignal, delivery: {ports: 'both'}): Promise<Admission & {connection: {url: string; token: string}}>
  startSession(command: Submission<StartSession<readonly FileUpload[]>>, signal: AbortSignal, delivery: {stream: true; ports?: 'both'}): AsyncGenerator<SessionEvent, void>
  startSession({files, requestId = crypto.randomUUID(), ...command}: Submission<StartSession<readonly FileUpload[]>>, signal: AbortSignal, delivery?: {stream?: true; ports?: 'both'}) {
    const body = requestBody({...command, requestId, ...(delivery?.ports && {ports: delivery.ports})}, files)
    if (delivery?.stream) return this.#events('startSession', undefined, body, signal)
    return this.#response('startSession', undefined, body, signal, 'application/json').then(async response => {
      const accepted = admission(await this.#readJSON(response, signal))
      if (!delivery?.ports) return accepted
      const token = response.headers.get(sessionPortHeader)
      if (!token) throw new Error('Missing port attachment for admitted session ' + accepted.sessionId)
      return {...accepted, connection: {url: this.url, token}}
    })
  }

  async forkSession(session: string, {requestId = crypto.randomUUID(), ...options}: Submission<ForkSession>, signal: AbortSignal): Promise<Admission> {
    return admission(await this.#json('forkSession', session, {...options, requestId}, signal))
  }

  streamSessionEvents(session: string, options: PortObservation, signal: AbortSignal): AsyncGenerator<SessionEvent, void> {
    return this.#events('streamSessionEvents', session, undefined, signal, options)
  }

  async readRuntime(signal: AbortSignal): Promise<{id: string}> {
    return runtimeIdentity(await this.#json('readRuntime', undefined, undefined, signal))
  }

  async listSessions(query: SessionQuery, signal: AbortSignal): Promise<SessionPage> {
    const page = await this.#json('listSessions', undefined, query, signal)
    try {return sessionPage(page)}
    catch (cause) {
      throw new ApiError({domain: 'runtime', code: 'state', reason: 'INCOMPATIBLE_SESSION_LIST',
        message: 'The runtime returned an incompatible session list.'}, {cause})
    }
  }

  async readSession(session: string, signal: AbortSignal): Promise<SessionObservation> {
    return observation(await this.#json('readSession', session, undefined, signal), session)
  }

  async openSessionView(session: string, surface: string | undefined, signal: AbortSignal): Promise<string> {
    return viewAddress(await this.#json('openSessionView', session, surface === undefined ? {} : {surface}, signal), this.#connection.url)
  }

  readonly history = {
    follow: (session: string, options: Pick<HistoryPageOptions, 'from' | 'published'>, signal: AbortSignal) =>
      HistorySnapshot.follow(this, {sessionId: session, ...options}, signal, delay),
    readEntries: async (session: string, page: HistoryPageOptions, signal: AbortSignal): Promise<HistoryPage> => {
      return historyPage(await this.#json('history.readEntries', session, page, signal), session)
    },

    searchEntries: async (request: SearchQuery, signal: AbortSignal) => {
      const query = {...request, sessionIds: [...request.sessionIds]}
      return searchResult(await this.#json('history.searchEntries', undefined, query, signal), query)
    },

    readValue: async ({sessionId, ...source}: ContentQuery, signal: AbortSignal): Promise<Value> => {
      return await this.#json('history.readValue', sessionId, source, signal) as Value
    },

    // Keep the native response stream and range headers. The caller consumes
    // or cancels the body under the lifetime of this authenticated connection.
    readFile: ({sessionId, position, ref, range}: ContentQuery & {range?: string}, signal: AbortSignal): Promise<Response> => {
      return this.#response('history.readFile', sessionId, undefined, signal, '*/*', new URLSearchParams({position, ref}), range)
    },
  }

  async writeSessionInput(session: string, {files = [], requestId = crypto.randomUUID(), ...command}: Submission<SessionInput<readonly FileUpload[]>>, signal: AbortSignal): Promise<Receipt> {
    return receipt(await this.#json('writeSessionInput', session, {...command, requestId}, signal, {files}))
  }

  async closeSessionInput(session: string, signal: AbortSignal): Promise<void> {await this.#json('closeSessionInput', session, undefined, signal)}
  async stopCurrentChildCall(session: string, call: string | undefined, signal: AbortSignal): Promise<void> {
    await this.#json('stopCurrentChildCall', session, undefined, signal, call === undefined ? undefined : {query: new URLSearchParams({callId: call})})
  }
  async listSessionModels(session: string, signal: AbortSignal): Promise<SessionModelsView> {
    return await this.#json('listSessionModels', session, undefined, signal) as SessionModelsView
  }
  async configureSession(session: string, update: SessionConfigureRequest, signal: AbortSignal): Promise<SessionConfiguration> {
    return await this.#json('configureSession', session, update, signal) as SessionConfiguration
  }
  async renameSession(session: string, title: string, signal: AbortSignal): Promise<void> {await this.#json('renameSession', session, {title}, signal)}
  async deleteSession(session: string, signal: AbortSignal): Promise<void> {await this.#json('deleteSession', session, undefined, signal)}
  async stopSession(session: string, signal: AbortSignal): Promise<void> {await this.#json('stopSession', session, undefined, signal)}

  async #response(id: RouteId, session: string | undefined, body: ReturnType<typeof requestBody>, signal: AbortSignal, accept: string,
    query?: URLSearchParams, range?: string): Promise<Response> {
    const path = routePath(id, session) + (query ? '?' + query : '')
    signal.throwIfAborted()
    this.#stop.signal.throwIfAborted()
    const headers = new Headers({accept, authorization: 'Bearer ' + this.#connection.token})
    if (range !== undefined) headers.set('range', range)
    const {contentType, ...payload} = body ?? {}
    if (contentType) headers.set('content-type', contentType)
    let response: Response
    try {
      // Native browser fetch requires a platform receiver or a bare call.
      const send = this.#send
      response = await send(this.#connection.url + path, {
        method: routes[id].method, headers, redirect: 'error', credentials: 'omit', cache: 'no-store',
        signal: AbortSignal.any([signal, this.#stop.signal]), ...payload,
      })
    } catch (error) {this.#connectionError(error, signal)}
    if (!response.ok) throw await responseFailure('runtime', response)
    if (!response.body || accept !== '*/*' && response.headers.get('content-type')?.split(';')[0] !== accept) {
      await response.body?.cancel()
      throw new Error('Unexpected runtime response')
    }
    return response
  }

  #connectionError(error: unknown, signal: AbortSignal): never {
    signal.throwIfAborted()
    this.#stop.signal.throwIfAborted()
    throw transportFailure(error, 'runtime')
  }

  // A connection can fail after fetch has already returned the headers.
  // Only reading bytes crosses the transport boundary. Decoding stays outside.
  async *#read(response: Response, signal: AbortSignal) {
    try {yield* response.body!}
    catch (error) {this.#connectionError(error, signal)}
  }

  async #json(id: RouteId, session: string | undefined, command: unknown, signal: AbortSignal,
    {query, files}: {query?: URLSearchParams; files?: readonly FileUpload[]} = {}): Promise<unknown> {
    const response = await this.#response(id, session, requestBody(command, files), signal, 'application/json', query)
    return this.#readJSON(response, signal)
  }

  async #readJSON(response: Response, signal: AbortSignal): Promise<unknown> {
    const decoder = new TextDecoder('utf-8', {fatal: true})
    let text = '', bytes = 0
    for await (const chunk of this.#read(response, signal)) {
      bytes += chunk.byteLength
      if (bytes > this.#bytes) throw new Error('Runtime response exceeds client capacity')
      text += decoder.decode(chunk, {stream: true})
    }
    return JSON.parse(text + decoder.decode())
  }

  async *#events(id: 'startSession' | 'streamSessionEvents', session: string | undefined, body: ReturnType<typeof requestBody>, signal: AbortSignal, {after, tail, includeInput}: PortObservation = {}): AsyncGenerator<SessionEvent, void> {
    const query = new URLSearchParams({...(after !== undefined && {after}), ...(tail !== undefined && {tail: String(tail)}), ...(includeInput && {includeInput: 'true'})})
    const response = await this.#response(id, session, body, signal, 'text/event-stream', query.size ? query : undefined)
    let needsReceipt = id === 'startSession', ended = false
    for await (const frame of readEvents(this.#read(response, signal), this.#bytes)) {
      if ('comment' in frame) continue
      const data: unknown = JSON.parse(frame.event.data)
      const name = frame.event.event
      if (name === 'problem') throw streamFailure(data, response)
      if (name && name !== 'message') throw new Error('Invalid session event')
      const event = sessionEvent(data)
      if (ended || (event.type === 'admitted') !== needsReceipt) throw new Error('Unexpected session event order')
      needsReceipt = false
      ended = event.type === 'outcome' || event.type === 'detached'
      yield event
    }
    if (!ended) throw transportFailure(new Error('Session stream ended without a terminal event'), 'runtime')
  }
}
