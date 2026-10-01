import {randomBytes} from 'node:crypto'
import {createServer} from 'node:http'
import {join} from 'node:path'
import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'
import {agentFixture} from '../../tests/fixtures/agent-ui.ts'
import {Host} from '../../composition/host.ts'
import {SystemClock} from '../../adapters/clock/system.ts'

export default scenario({
  id: 'embedded-interface', version: '1', boundary: 'desktop', modelMode: 'controlled', timeoutMs: 180000, evidenceBytes: 67108864,
  description: 'Actual Windows ServicePane reports native frame refusal and recovers after the server permits cross-origin embedding; CSP stays enforced.',
  async run(context) {
    const desktop = await DesktopDriver.open(context)
    let allowed = false
    const site = createServer((_request, response) => {
      response.setHeader('Content-Type', 'text/html; charset=utf-8')
      response.setHeader('Content-Security-Policy', allowed ? `frame-ancestors ${desktop.origin}` : "frame-ancestors 'self'")
      response.end('<!doctype html><html><body><h1>Embedded application ready</h1></body></html>')
    })
    await new Promise<void>(resolve => site.listen(0, '127.0.0.1', resolve))
    context.defer('site', () => new Promise<void>(resolve => {site.closeAllConnections(); site.close(() => resolve())}))
    const url = `http://127.0.0.1:${(site.address() as {port: number}).port}/`
    const fixture = await agentFixture(join(context.directory, 'machine.sqlite'))
    const token = randomBytes(32).toString('hex')
    const host = new Host(fixture.machine, {token, entry: fixture.entry, clientOrigin: desktop.origin,
      limits: {calls: 16, steps: 64, concurrency: 2, timeout: 120000}}, new SystemClock(), [{name: 'services',
        read: async () => ({items: [{id: 'service:frame-witness', name: 'Embedding witness', driver: 'process', desired: 'running', status: 'running', observation: {url}}]}),
        send: async () => {allowed = true; return {allowed}},
        async *subscribe(signal) {
          yield await this.read(signal)
          if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), {once: true}))
        },
      }])
    context.defer('host', () => host.close())
    await desktop.run('evals/journeys/embedded-interface.ts', {url}, {url: await host.listen(), token})
  },
  graders: [{id: 'frame-refusal-and-recovery', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{blocked: string; recovered: boolean}>('desktop/embedded-interface')
    return {status: result.blocked.includes('could not open') && result.recovered ? 'pass' : 'fail',
      explanation: 'Native blocked embedding is visible in ServicePane; retry after correcting the exact server policy displays the real application.',
      evidence: ['desktop/embedded-interface', 'desktop/embedded-blocked.png', 'desktop/embedded-recovered.png']}
  }}],
})
