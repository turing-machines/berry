import {createParser, type EventSourceMessage} from 'eventsource-parser'
import {utf8Length} from '../../utils/utf8.ts'

export type EventFrame = Readonly<{event: EventSourceMessage}> | Readonly<{comment: string}>

// Only complete SSE frames leave this boundary. An interrupted frame is never
// joined to bytes from another response or advanced as a received cursor.
export async function* readEvents(input: AsyncIterable<Uint8Array>, maximum: number): AsyncGenerator<EventFrame> {
  const decoder = new TextDecoder('utf-8', {fatal: true}), frames: EventFrame[] = []
  const parser = createParser({maxBufferSize: maximum, onError: error => {throw error},
    onEvent: event => {
      if (utf8Length(event.data) + utf8Length(event.id ?? '') + utf8Length(event.event ?? '') > maximum)
        throw new Error('Event stream frame exceeds its allowance')
      frames.push({event})
    }, onComment: comment => {frames.push({comment})}})
  for await (const chunk of input) {
    parser.feed(decoder.decode(chunk, {stream: true}))
    for (const frame of frames) yield frame
    frames.length = 0
  }
  parser.feed(decoder.decode())
  for (const frame of frames) yield frame
}

export function eventText(frame: EventFrame): string {
  if ('comment' in frame) return ': ' + frame.comment + '\n\n'
  const {event} = frame
  return (event.id === undefined ? '' : `id: ${event.id}\n`)
    + (event.event === undefined ? '' : `event: ${event.event}\n`)
    + event.data.split('\n').map(line => 'data: ' + line + '\n').join('') + '\n'
}
