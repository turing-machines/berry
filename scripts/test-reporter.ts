import {tap, type TestEvent} from 'node:test/reporters'

// Keep Node's failure formatting, including worker exit codes and signals.
// The unfiltered TAP stream is retained independently by the invocation owner.
export default async function* report(source: AsyncIterable<TestEvent>) {
  async function* visible() {
    for await (const event of source) if (['test:fail', 'test:diagnostic', 'test:stderr', 'test:coverage', 'test:summary'].includes(event.type))
      yield event
  }
  yield* tap(visible())
}
