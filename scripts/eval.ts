import {guardWorkload} from './workload.ts'
import {readFile, mkdtemp} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {runExperiment, runTrial} from '../evals/runner.ts'
import {credentials} from '../evals/evidence.ts'
import {snapshot} from '../evals/snapshot.ts'
import {readSuite, planSuite, selectCases} from '../evals/suite.ts'
import {qualify} from '../evals/qualification.ts'
import {alive} from '../evals/nightly/process.ts'
import {qualificationReporter} from './eval-reporter.ts'
import {serveDashboard} from '../evals/dashboard/server.ts'

const args = process.argv.slice(2)
const operation = args.shift(), selected = args.shift()
const options: Record<string, string> = {}
while (args.length) {
  const key = args.shift()!, value = args.shift()
  if (!['--input', '--repetitions', '--timeout-ms', '--scenario', '--resource', '--desktop', '--windows-node', '--resource-wait-ms', '--browser-directory', '--output', '--native-source', '--check', '--cases', '--port'].includes(key) || !value || key in options) throw new Error('Invalid evaluation option: ' + key)
  options[key] = value
}
if (!['run', 'assess', 'plan', 'suite', 'qualify', 'resume', 'status', 'dashboard'].includes(operation ?? '') || !selected) throw new Error('Usage: npm run eval -- run <scenario.ts> | assess <trial-directory> | plan <suite.json> | suite <suite.json> [--desktop distribution] | qualify <suite.json> [--native-source distribution] [--output new-directory] | resume <qualification-directory> | status <directory> | dashboard <runs-directory> [--port number]. See evals/README.md.')
if (options['--windows-node'] && !options['--desktop'] && !['qualify', 'resume'].includes(operation!)) throw new Error('--windows-node requires --desktop or qualify/resume')
const allowed: Record<string, readonly string[]> = {
  plan: ['--cases'], status: [], dashboard: ['--port'],
  suite: ['--desktop', '--windows-node', '--resource', '--resource-wait-ms', '--browser-directory', '--output', '--cases'],
  qualify: ['--native-source', '--windows-node', '--browser-directory', '--output', '--check', '--cases'],
  resume: ['--native-source', '--windows-node', '--browser-directory', '--output'],
  assess: ['--scenario'],
  run: ['--input', '--repetitions', '--timeout-ms', '--resource', '--desktop', '--windows-node', '--resource-wait-ms', '--browser-directory', '--output'],
}
for (const name of Object.keys(options)) if (!allowed[operation!]!.includes(name)) throw new Error('Option is not valid for ' + operation + ': ' + name)
if (options['--check'] && !['suite', 'full'].includes(options['--check'])) throw new Error('--check requires suite or full')
if (!['status', 'plan', 'dashboard'].includes(operation!)) await guardWorkload()
const environment = Object.fromEntries(['OPENROUTER_API_KEY', 'ANTHROPIC_API_KEY', 'SERPER_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'BERRY_CLOUD_ENROLLMENT_KEY', 'BERRY_CLOUD_ACCEPTANCE_PASSWORD',
  ...(['evals/scenarios/client-audio.ts', 'evals/scenarios/gemini-conversation.ts', 'evals/scenarios/gemini-conversation-live.ts', 'evals/scenarios/webrtc-native-tls.ts', 'evals/scenarios/webrtc-native-tls-windows.ts', 'evals/scenarios/client-audio-windows.ts', 'evals/scenarios/webrtc-playout-windows.ts'].includes(selected ?? '') ? ['BERRY_TURN_TEST_ISSUER'] : []),
  ...(['evals/scenarios/resend-receiving.ts', 'evals/scenarios/cloud-auth-mail.ts', 'evals/scenarios/cloud-commercial-live.ts'].includes(selected ?? '') ? ['RESEND_API_KEY'] : [])]
  .flatMap(key => process.env[key] ? [[key, process.env[key]!]] : []))
const controller = new AbortController()
process.once('SIGINT', () => controller.abort()); process.once('SIGTERM', () => controller.abort())
const module = (name: string) => ['finite', 'resident', 'bundle', 'conversation', 'desktop', 'desktop-smoke'].includes(name) ? `evals/scenarios/${name}.ts` : name
if (operation === 'status') {
  const directory = resolve(selected)
  const read = (name: string) => readFile(join(directory, name), 'utf8').then(JSON.parse).catch(error => {if (error.code !== 'ENOENT') throw error})
  const report = await read('qualification.json') ?? await read('experiment.json') ?? await read('report.json')
  if (!report) throw new Error('No qualification, experiment or trial report: ' + directory)
  const ownerAlive = report.owner ? await alive(report.owner) : undefined
  const interrupted = ownerAlive === false && ['running', 'preparing', 'waiting-for-resource'].includes(report.status)
  console.log(JSON.stringify({directory, ...report, ...(ownerAlive === undefined ? {} : {ownerAlive}),
    ...(interrupted ? {status: 'interrupted', recordedStatus: report.status, observation: 'The original supervisor no longer exists; its files are retained unchanged.'} : {})}, null, 2))
} else if (operation === 'dashboard') {
  const port = Number(options['--port'] ?? 4848)
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error('--port requires a TCP port number')
  const dashboard = await serveDashboard(resolve(selected), port)
  console.log(JSON.stringify({directory: resolve(selected), url: dashboard.url}))
  process.once('SIGINT', () => void dashboard.close()); process.once('SIGTERM', () => void dashboard.close())
} else if (operation === 'plan') {
  console.log(JSON.stringify(await planSuite(process.cwd(), selectCases(await readSuite(process.cwd(), selected), options['--cases']?.split(','))), null, 2))
} else if (operation === 'qualify' || operation === 'resume') {
  const reporter = qualificationReporter(value => console.log(JSON.stringify(value)))
  const previous = operation === 'resume' ? JSON.parse(await readFile(join(resolve(selected), 'qualification.json'), 'utf8')) : undefined
  const result = await qualify({root: process.cwd(), suite: previous?.suite ?? selected, signal: controller.signal, hostSecrets: credentials(process.env),
    ...(options['--check'] ? {check: options['--check'] as 'suite' | 'full'} : {}),
    ...(options['--cases'] ? {cases: options['--cases'].split(',')} : {}),
    ...(previous ? {resume: resolve(selected)} : {}),
    ...(options['--output'] ? {directory: options['--output']} : {}),
    ...(options['--native-source'] ? {nativeSource: options['--native-source']} : {}),
    ...(options['--windows-node'] ? {windowsNode: options['--windows-node']} : {}),
    ...(options['--browser-directory'] ? {browserDirectory: resolve(options['--browser-directory'])} : {}),
    onProgress: reporter.progress})
  reporter.complete(result.directory, result.report)
  process.exitCode = result.report.status === 'pass' ? 0 : 1
} else if (operation === 'run' || operation === 'suite') {
  const input = options['--input'] ? JSON.parse(await readFile(options['--input'], 'utf8')) : {}
  const selectedSuite = operation === 'suite' ? selectCases(await readSuite(process.cwd(), selected), options['--cases']?.split(',')) : undefined
  const result = await runExperiment({root: process.cwd(), scenario: selectedSuite?.cases[0]!.scenario ?? module(selected), input, environment, hostSecrets: credentials(process.env), signal: controller.signal,
    ...(selectedSuite ? {cases: selectedSuite.cases, controlledOnly: true, stopOnFailure: true} : {}),
    ...(options['--output'] ? {directory: options['--output']} : {}),
    onStart: directory => console.log(JSON.stringify({directory, status: 'preparing'})),
    ...(options['--browser-directory'] ? {browserDirectory: resolve(options['--browser-directory'])} : {}),
    ...(options['--desktop'] ? {desktop: {directory: options['--desktop'], node: options['--windows-node'] ?? 'C:\\Berry\\resources\\runtime\\node\\node.exe'}} : {}),
    ...(options['--resource'] ? {resource: options['--resource']} : {}),
    ...(options['--resource-wait-ms'] ? {waitResourceMs: Number(options['--resource-wait-ms'])} : {}),
    ...(options['--repetitions'] ? {repetitions: Number(options['--repetitions'])} : {}),
    ...(options['--timeout-ms'] ? {timeoutMs: Number(options['--timeout-ms'])} : {})})
  console.log(JSON.stringify({directory: result.directory, status: result.status, requested: result.requested, ...result.counts, consecutive: result.consecutive}, null, 2))
  process.exitCode = result.trials.length === result.requested && result.trials.every(trial => trial.status === 'pass') ? 0 : 1
} else {
  const original = resolve(selected), manifest = JSON.parse(await readFile(join(original, 'manifest.json'), 'utf8'))
  const directory = await mkdtemp(join(tmpdir(), 'berry-eval-assess-'))
  const source = await snapshot(process.cwd(), join(directory, 'source'))
  const report = await runTrial(source, join(directory, 'assessment'), {scenario: module(options['--scenario'] ?? manifest.scenario), environment, hostSecrets: credentials(process.env), signal: controller.signal,
    ...(manifest.executionProfile ? {executionProfile: manifest.executionProfile} : {})}, original)
  console.log(JSON.stringify({directory, report}, null, 2))
  process.exitCode = report.status === 'pass' ? 0 : 1
}
