import type {IncomingMessage, ServerResponse} from 'node:http'
import {delay} from '../clock/delay.ts'
import {primaryCallId} from '../../runtime/control/call/id.ts'
import type {Client} from '../../runtime/control/client.ts'
import type {Outcome} from '../../runtime/control/outcome.ts'
import {Content} from '../../runtime/memory/content.ts'
import {encode, type Value} from '../../runtime/memory/value.ts'
import {HistorySnapshot} from '../../runtime/control/history-snapshot.ts'
import {historyValues, primaryPort} from '../../runtime/control/history-entry.ts'
import {body, HTTPError} from '../../server/request.ts'
import {startEvents, writeEvent} from '../../server/events.ts'
import {isObject} from '../../utils/object.ts'
import {event, runInput, textEvents} from './protocol.ts'

// This finite-run protocol borrows the same authenticated Client as the SDK.
// The journal provides stable event identities for live delivery and replay.
export const agUI = {
  id: 'runAgentWithAGUI' as const,
  async serve(request: IncomingMessage, response: ServerResponse, client: Client, bytes: number, disconnect: AbortSignal) {
    const signal = AbortSignal.any([disconnect, AbortSignal.timeout(300000)])
    const data = await body(request, Math.min(bytes, 1048576))
    let run
    try {run = runInput(data as Value)} catch (error) {throw new HTTPError(400, (error as Error).message)}
    signal.throwIfAborted()
    const {threadId, runId, target} = run
    const identity = 'agui:' + new Content([target, threadId, runId], 8192).ref.slice(7)
    const {sessionId: session, attachment} = await client.startSession({binding: target, input: run.input, requestId: identity, persist: true}, signal, {attach: true})
    response.setHeader('cache-control', 'no-store')
    startEvents(response)
    const send = (value: Value) => writeEvent(response, 'data: ' + JSON.stringify(event(value)) + '\n\n', signal)
    await send({type: 'RUN_STARTED', threadId, runId, metadata: {berry: {session}}})
    // Drain only our attachment. On disconnect the consumer detaches and
    // the accepted session keeps its normal port/backpressure semantics.
    const observing = new AbortController()
    const port = AbortSignal.any([signal, observing.signal])
    const drain = async () => {if (attachment) while (!(await attachment.read(port)).done) port.throwIfAborted()}
    const drained = drain().catch(() => {}) // History still owns the committed outcome across unload.
    const visible = historyValues(session, query => client.history.readValue(query, signal))
    const primary = primaryCallId(session)
    let messages = 0
    try {
      for await (const entry of HistorySnapshot.follow(client, {sessionId: session}, signal, delay)) {
        if (primaryPort(entry, primary) === 'io.output') {
          const value = await visible(entry, 'content')
          if (isObject(value) && value.type === 'ag-ui' && isObject(value.event)) {
            if (!['STATE_SNAPSHOT','STATE_DELTA','ACTIVITY_SNAPSHOT','ACTIVITY_DELTA','CUSTOM'].includes(String(value.event.type)))
              throw new Error('Unsupported authored AG-UI event')
            const metadata = isObject(value.event.metadata) ? value.event.metadata : {}
            await send({...value.event, metadata:{...metadata, berry:{session, position:entry.position}}} as Value)
          } else {
            for (const item of textEvents(entry.position, value)) await send(item)
            messages++
          }
        } else if (entry.type === 'tool.call' && entry.parent === primary) {
          await send({type:'TOOL_CALL_START',toolCallId:entry.call,toolCallName:entry.binding!})
          await send({type:'TOOL_CALL_ARGS',toolCallId:entry.call,delta:encode(await visible(entry, 'input'))})
          await send({type:'TOOL_CALL_END',toolCallId:entry.call})
        } else if (entry.type === 'tool.result' && entry.parent === primary) {
          const outcome = entry.outcome as Outcome
          const value = await visible(entry, 'outcome.value')
          await send({type: 'TOOL_CALL_RESULT', toolCallId: entry.call, messageId: entry.position,
            role: 'tool', content: encode({...outcome, value})})
        } else if (entry.type === 'call.outcome' && entry.call === primary) {
          const outcome = entry.outcome as Outcome, result = await visible(entry, 'outcome.value')
          if (outcome.status === 'completed') {
            if (!messages) for (const item of textEvents(entry.position, result)) await send(item)
            await send({type: 'RUN_FINISHED', threadId, runId, result})
          } else if (outcome.status === 'cancelled') await send({type:'RUN_FINISHED',threadId,runId,outcome:{type:'cancelled'}})
          else await send({type:'RUN_ERROR', code:outcome.status, message:encode(result)})
          response.end()
          return
        }
      }
    } catch (error) {
      if (!signal.aborted) await send({type: 'RUN_ERROR', code: 'observation_failed', message: (error as Error).message})
    } finally {
      observing.abort()
      if (!response.destroyed && !response.writableEnded) response.end()
      await drained
    }
  },
}
