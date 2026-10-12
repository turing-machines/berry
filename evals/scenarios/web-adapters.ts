import {scenario} from '../scenario.ts'
import {MachineDriver} from '../drivers/machine.ts'
import {trajectory} from '../graders/trajectory.ts'
import {isDeepStrictEqual} from 'node:util'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import type {Json} from '../../machine/memory/value.ts'

// Real network, deterministic callers: no model inference and no user machine.
// Search uses exactly the configured provider, without silently switching it.
export default scenario({
  id: 'web-adapters', version: '1', boundary: 'api', modelMode: 'none', timeoutMs: 180000, evidenceBytes: 16777216,
  description: 'Public search, page fetch, metadata, complete download and retained results through the ordinary owner API.',
  async run(context) {
    const driver = await MachineDriver.open(context, 'evals/fixtures/web.yaml')
    const results: Json[] = []
    const inputs = [
      {operation: "serper.search", args: {query: 'site:w3.org Tim Berners-Lee WorldWideWeb first browser', limit: 3}},
      {operation: "web.fetch", args: {url: 'https://example.com/'}},
      {operation: "web.fetch", args: {url: 'https://example.com/', method: 'HEAD'}},
      {operation: "web.preview", args: {url: 'https://example.com/'}},
      {operation: "web.fetch", args: {url: 'https://example.com/', to: 'downloads/example.html'}},
    ] as Json[]
    let first = ''
    for (const [index, input] of inputs.entries()) {
      const id = await driver.start(input, `web-${index}`)
      if (!index) first = id
      const view = await driver.wait(id)
      results.push(view.outcome as Json)
    }
    const before = await driver.api.calls(first, context.signal)
    await driver.reopen()
    const retry = await driver.start(inputs[0]!, 'web-0')
    const restored = await driver.api.calls(first, context.signal)
    const bytes = await readFile(join(context.workspace, 'downloads/example.html'))
    await context.evidence.save('download', bytes, 'text/html')
    await context.evidence.json('result', {results, sameExecution: retry === first, sameCalls: isDeepStrictEqual(before, restored),
      completeDownload: bytes.toString().includes('Example Domain')})
  },
  graders: [trajectory, {id: 'web-results', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{results: {status: string; content: {results?: {url: string}[]; text?: string; metadata?: {title: string}; title?: string; status?: number; file?: {bytes: number}}}[]; sameExecution: boolean; sameCalls: boolean; completeDownload: boolean}>('result')
    const values = result.results.map(item => item.content)
    const ok = result.results.length === 5 && result.results.every(item => item.status === 'completed')
      && (values[0]?.results?.length ?? 0) > 0 && (values[1]?.text?.length ?? 0) > 0 && values[1]?.metadata?.title === 'Example Domain' && values[2]?.status === 200
      && values[3]?.title === 'Example Domain' && (values[4]?.file?.bytes ?? 0) > 0 && result.sameExecution && result.sameCalls && result.completeDownload
    return {status: ok ? 'pass' : 'fail', explanation: ok ? 'The configured search returned sources; fetch, HEAD, preview and download completed; reopening preserved accepted calls.'
      : 'One or more web operations or restoration checks did not meet the recorded criteria; inspect result for exact outcomes.', evidence: ['result', 'download', 'history.bundle']}
  }}],
})
