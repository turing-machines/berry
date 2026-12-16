import type {PortObservation, SessionEvent} from '../../server/protocol.ts'
import {pageLimit} from '../../runtime/control/session-page.ts'

// A terminal paints the captured window once. Live events each get a frame.
// Keep port values individually framed on the wire, even for a large message.
export async function* terminalFrames(rows: number, stream: (options: PortObservation) => AsyncIterable<SessionEvent>) {
  const tail = Math.min(pageLimit.maximum, Math.max(1, rows))
  let frame: SessionEvent[] = []
  for await (const event of stream({includeInput: true, tail})) {
    frame.push(event)
    if ('more' in event && event.more) continue
    yield frame
    frame = []
  }
}
