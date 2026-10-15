import {trajectoryGrader} from '../graders/trajectory.ts'
import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

type Diagnostic = {type: string; at?: number; url?: string; method?: string; error?: string; message?: string}
type Closure = {at: number; end: number; machineUrl?: string; kind?: 'disconnect' | 'selection'}

export function unexpectedConversationDiagnostics(diagnostics: readonly Diagnostic[], closures: readonly Closure[]): readonly Diagnostic[] {
  // A deliberate restart closes the backend while its renderer may still poll.
  // Keep those observations, but admit only refused GETs to that exact machine
  // during its recorded close interval, and their matching Chromium messages.
  const duringClose = (item: Diagnostic, kind?: Closure['kind']) => typeof item.at === 'number' && typeof item.url === 'string'
    && closures.some(close => (!kind || close.kind === kind) && close.machineUrl && close.at <= item.at! && item.at! <= close.end
      && new URL(item.url!).origin === new URL(close.machineUrl).origin)
  // The client replaces its one shared observation stream whenever the set of
  // observed topics changes, cancelling the previous GET to that same machine.
  const replaced = (item: Diagnostic) => typeof item.url === 'string' && new URL(item.url).pathname === '/observations'
    && closures.some(close => close.machineUrl && new URL(item.url!).origin === new URL(close.machineUrl).origin)
  const expected = diagnostics.filter(item => item.type === 'requestfailed' && item.method === 'GET'
    && (item.error === 'net::ERR_CONNECTION_REFUSED' && duringClose(item)
      || item.error === 'net::ERR_ABORTED' && (duringClose(item, 'disconnect') || replaced(item)
        || duringClose(item, 'selection') && ['/machine', '/instances'].includes(new URL(item.url!).pathname))))
  return diagnostics.filter(item => !expected.includes(item) && !(item.type === 'error'
    && item.message === 'Failed to load resource: net::ERR_CONNECTION_REFUSED' && duringClose(item)
    && expected.some(request => request.error === 'net::ERR_CONNECTION_REFUSED'
      && request.url === item.url && Math.abs(request.at! - item.at!) <= 50)))
}

// Arbitrary user journeys share this lifecycle, but must provide their own
// acceptance criteria. This preset only checks a basic visible conversation.
export default scenario({
  id: 'desktop-conversation', version: '1', boundary: 'desktop', modelMode: 'live', timeoutMs: 600000, evidenceBytes: 134217728,
  description: 'First setup and a user conversation in an isolated packaged Windows machine.',
  async run(context) {
    const {prompt, expected, agent = 'assistant'} = context.input
    if (typeof prompt !== 'string' || !prompt || typeof expected !== 'string' || !expected || typeof agent !== 'string') throw new Error('Desktop conversation requires prompt, expected and agent')
    const desktop = await DesktopDriver.open(context)
    await desktop.run('evals/journeys/conversation.ts', {prompt, expected, agent})
  },
  graders: [trajectoryGrader('desktop/history.bundle'), {id: 'visible-answer', version: '3', required: true, async assess(evidence) {
    const result = await evidence.json<{expected: string; text: string}>('desktop/result')
    const restart = await evidence.json<{before: string; after: string}>('desktop/restart')
    const diagnostics = await evidence.json<Diagnostic[]>('desktop/diagnostics')
    const names = evidence.index.entries.filter(entry => /^desktop\/close\/\d+$/.test(entry.name)).map(entry => entry.name)
    const closures = await Promise.all(names.map(async name => ({...await evidence.json<{at: number; machineUrl?: string}>(name),
      end: (await evidence.json<{at: number}>(name.replace('/close/', '/closed/'))).at})))
    const errors = unexpectedConversationDiagnostics(diagnostics, closures)
    return {status: result.text.includes(result.expected) && restart.before === restart.after && !errors.length ? 'pass' : 'fail',
      explanation: `Expected answer is visible after delivery and reopening, with retained machine history. ${errors.length} unexpected diagnostics; ${diagnostics.length - errors.length} refused shutdown observations retained. This does not grade application construction.`,
      evidence: ['desktop/result', 'desktop/history.bundle', 'desktop/diagnostics', 'desktop/restart', ...names.flatMap(name => [name, name.replace('/close/', '/closed/')])]}
  }}],
})
