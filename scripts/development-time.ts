import {mkdir, readFile, readdir, writeFile} from 'node:fs/promises'
import {homedir, tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {performance} from 'node:perf_hooks'
import {timingDirectory} from '../evals/timing.ts'
import {codexTiming} from '../evals/analysis/codex-time.ts'
import {qualificationTiming, timingJournals, workloadTiming} from '../evals/analysis/development-sources.ts'
import {summarize, traceEvents, type Segment} from '../evals/analysis/development-time.ts'
import {guardWorkload} from './workload.ts'
import {otelTiming} from '../evals/analysis/otel-time.ts'

const args = process.argv.slice(2), receipts: string[] = []
let sessionId = process.env.CODEX_THREAD_ID, since = 0, until = Date.now(), codex: string | undefined
let output = resolve(tmpdir(), 'berry-development-time', new Date().toISOString().replaceAll(':', '-'))
let journal = timingDirectory(), workloads: string | undefined
for (let index = 0; index < args.length; index += 2) {
  const flag = args[index], value = args[index + 1]
  if (!value) throw new Error('Expected a value after ' + flag)
  switch (flag) {
    case '--session': sessionId = value === 'current' ? process.env.CODEX_THREAD_ID : value; break
    case '--since': since = Date.parse(value); break
    case '--until': until = Date.parse(value); break
    case '--codex': codex = resolve(value); break
    case '--output': output = resolve(value); break
    case '--journal': journal = resolve(value); break
    case '--workloads': workloads = resolve(value); break
    case '--receipt': receipts.push(resolve(value)); break
    default: throw new Error('Unknown development timing option: ' + flag)
  }
}
if (!sessionId || !/^[a-zA-Z0-9_.:-]{1,128}$/.test(sessionId)) throw new Error('Select --session <id> or run inside a Codex session')
if (!Number.isFinite(since) || !Number.isFinite(until) || until <= since) throw new Error('Expected a valid increasing UTC time window')
await guardWorkload()
const started = performance.now()
if (!codex) {
  const root = join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'sessions')
  const matches: string[] = []
  async function find(directory: string, depth: number): Promise<void> {
    for (const entry of await readdir(directory, {withFileTypes: true})) {
      if (entry.isDirectory() && depth < 3) await find(join(directory, entry.name), depth + 1)
      else if (entry.isFile() && entry.name.endsWith('-' + sessionId + '.jsonl')) matches.push(join(directory, entry.name))
    }
  }
  await find(root, 0)
  if (matches.length !== 1) throw new Error('Expected exactly one Codex rollout; select --codex <file> explicitly')
  codex = matches[0]!
}
const native = await codexTiming(codex, sessionId, since, until)
// A live report ends at the last observed event, not an invented completion now.
until = Math.min(until, native.observedUntil)
if (until <= since) throw new Error('No session events observed in the selected window')
const stages = await timingJournals(journal, sessionId, since, until)
const nativeOtel = await otelTiming(join(journal, 'otel'), sessionId, since, until)
if (!workloads) {
  try {workloads = JSON.parse(await readFile(process.env.BERRY_WORKLOAD_CONFIG ?? join(homedir(), '.config/berry/workloads.json'), 'utf8')).windowsDirectory}
  catch (error) {if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error}
}
const segments = new Map<string, Segment>([...native.segments, ...stages.segments, ...nativeOtel.segments].map(item => [item.id, item]))
for (const directory of receipts) for (const item of await qualificationTiming(directory, sessionId, since, until)) if (!segments.has(item.id)) segments.set(item.id, item)
if (workloads) for (const item of await workloadTiming(workloads, stages.jobs, sessionId, since, until)) segments.set(item.id, item)
const selected = [...segments.values()], report = {sessionId, generatedAt: new Date().toISOString(),
  observedUntil: new Date(until).toISOString(), since: new Date(since).toISOString(),
  sources: {codex, journal, receipts, workloads, records: native.records, malformed: native.malformed + stages.malformed + nativeOtel.malformed,
    otelSegments: nativeOtel.segments.length, otelUnassociated: nativeOtel.unassociated},
  ...summarize(selected), reportElapsedMs: performance.now() - started}
await mkdir(output, {recursive: false, mode: 0o700}).catch(async error => {
  if (error.code === 'ENOENT') {await mkdir(resolve(output, '..'), {recursive: true}); await mkdir(output, {mode: 0o700})}
  else throw error
})
await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n', {mode: 0o600})
await writeFile(join(output, 'trace.json'), JSON.stringify(traceEvents(selected)) + '\n', {mode: 0o600})
const minutes = (ms: number) => (ms / 60000).toFixed(2)
const text = ['# Development time', '', 'Session: `' + sessionId + '`', '',
  'Observed through ' + report.observedUntil + '. Open segments have observed duration only.', '',
  `Active turns: ${minutes(report.activeMs)} min. Measured: ${minutes(report.measuredMs)} min. Unattributed: ${minutes(report.unattributedMs)} min.`, '',
  report.accounting, '', '| Category | Wall minutes (overlapping) | Segments |', '| --- | ---: | ---: |',
  ...report.categories.map(item => `| ${item.category} | ${minutes(item.wallMs)} | ${item.count} |`), '',
  'Open trace.json in https://ui.perfetto.dev to inspect individual segments. No prompt, reasoning, command argument or tool output text is exported.', '',
  'Model/network time requires native OpenTelemetry; rollout item timestamps alone cannot measure it. model-transport includes provider and network waiting, not GPU inference alone. Native scope containers do not increase measured coverage.']
await writeFile(join(output, 'report.md'), text.join('\n') + '\n', {mode: 0o600})
console.log(JSON.stringify({directory: output, activeMs: report.activeMs, measuredMs: report.measuredMs,
  unattributedMs: report.unattributedMs, categories: report.categories, reportElapsedMs: report.reportElapsedMs}))
