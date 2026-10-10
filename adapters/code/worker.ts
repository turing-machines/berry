import { parentPort } from 'node:worker_threads'
import { compileReplay } from './evaluate.ts'
import type { CodeOptions } from '../../machine/code.ts'

if (!parentPort) throw new Error('JavaScript evaluation requires a worker')
parentPort.on('message', (request: { id: number; source: string; options: CodeOptions; input: string } | null) => {
  if (request === null) { parentPort!.close(); return }
  const {id, source, options, input} = request
  parentPort!.postMessage({id, started: true})
  try { parentPort!.postMessage({ id, step: compileReplay(source, options)(input) }) }
  catch (error) {
    // Only bounded diagnostics leave the isolated evaluator, never host stacks
    // or the QuickJS context carried by its exception object.
    const cause = error instanceof Error ? error.cause as { stack?: unknown } | undefined : undefined
    const sources = {[options.module ?? 'routine.js']: source, ...options.modules}
    const names = Object.keys(sources).map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
    const frames = cause && typeof cause.stack === 'string'
      ? [...cause.stack.matchAll(new RegExp(`(${names}):(\\d+)(?::\\d+)?\\b`, 'g'))].slice(0, 8) : []
    const locations = frames.map(match => match[0]).join(', ').slice(0, 240)
    const first = frames[0]
    const excerpt = first ? sources[first[1]!]!.split('\n')[Number(first[2]) - 1]?.trim().slice(0, 240) : undefined
    parentPort!.postMessage({ id, error: `JavaScript step failed: ${error instanceof Error
      ? error.message.slice(0, 1700) : 'Guest threw a non-Error value'}${locations ? ` (${locations})` : ''}${excerpt ? ` Source: ${excerpt}` : ''}` })
  }
})
