import {tap, type TestEvent} from 'node:test/reporters'
import {relative} from 'node:path'

// Keep Node's failure formatting, including worker exit codes and signals.
// The unfiltered TAP stream is retained independently by the invocation owner.
export default async function* report(source: AsyncIterable<TestEvent>) {
  const slowest: {file: string, line: number, durationMs: number, nesting: number}[] = []
  async function* visible() {
    for await (const event of source) {
      if (event.type === 'test:pass' || event.type === 'test:fail') {
        const data = event.data, durationMs = data.details.duration_ms
        // Native durations are independent of reporter delivery order. Names
        // and payloads stay in TAP; locations identify slow work in the preview.
        if (data.file && data.line && data.details.type !== 'suite' && !data.skip && !data.todo
          && Number.isFinite(durationMs) && durationMs > 0) {
          const file = relative(process.cwd(), data.file).replaceAll('\\', '/').replace(/[\x00-\x1f\x7f]/g, '?').slice(-180)
          slowest.push({file, line: data.line, durationMs, nesting: data.nesting})
          slowest.sort((a, b) => b.durationMs - a.durationMs || a.file.localeCompare(b.file) || a.line - b.line)
          slowest.length = Math.min(slowest.length, 5)
        }
      }
      if (['test:fail', 'test:diagnostic', 'test:stderr', 'test:coverage', 'test:summary'].includes(event.type)) yield event
    }
    if (slowest.length) {
      yield {type: 'test:diagnostic', data: {nesting: 0, level: 'info', message: 'Slowest tests (native durations may overlap):'}} as const
      for (const item of slowest) yield {type: 'test:diagnostic', data: {nesting: 0, level: 'info',
        message: item.file + ':' + item.line + ' ' + item.durationMs.toFixed(1) + ' ms (nesting ' + item.nesting + ')'}} as const
    }
  }
  yield* tap(visible())
}
