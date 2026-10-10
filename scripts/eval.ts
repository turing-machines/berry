import {guardWorkload} from './workload.ts'
import {readFile, mkdtemp} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {runExperiment, runTrial} from '../evals/runner.ts'
import {credentials} from '../evals/evidence.ts'
import {snapshot} from '../evals/snapshot.ts'

await guardWorkload()

const args = process.argv.slice(2)
const operation = args.shift(), selected = args.shift()
const options: Record<string, string> = {}
while (args.length) {
  const key = args.shift()!, value = args.shift()
  if (!['--input', '--repetitions', '--timeout-ms', '--scenario', '--resource', '--desktop', '--windows-node', '--resource-wait-ms', '--browser-directory'].includes(key) || !value || key in options) throw new Error('Invalid evaluation option: ' + key)
  options[key] = value
}
if (!['run', 'assess'].includes(operation ?? '') || !selected) throw new Error('Usage: npm run eval -- run <finite|resident|bundle|conversation|desktop|desktop-smoke|scenario.ts> [--input file.json] [--repetitions N] [--timeout-ms N] [--resource name] [--desktop distribution] [--windows-node node.exe] [--resource-wait-ms N] [--browser-directory playwright-cache] | assess <trial-directory> [--scenario scenario.ts]')
if (options['--windows-node'] && !options['--desktop']) throw new Error('--windows-node requires --desktop')
const environment = Object.fromEntries(['OPENROUTER_API_KEY', 'ANTHROPIC_API_KEY', 'SERPER_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'BERRY_CLOUD_ENROLLMENT_KEY', 'BERRY_CLOUD_ACCEPTANCE_PASSWORD',
  ...(['evals/scenarios/client-audio.ts', 'evals/scenarios/gemini-conversation.ts', 'evals/scenarios/gemini-conversation-live.ts', 'evals/scenarios/webrtc-native-tls.ts', 'evals/scenarios/webrtc-native-tls-windows.ts', 'evals/scenarios/client-audio-windows.ts', 'evals/scenarios/webrtc-playout-windows.ts'].includes(selected ?? '') ? ['BERRY_TURN_TEST_ISSUER'] : []),
  ...(['evals/scenarios/resend-receiving.ts', 'evals/scenarios/cloud-auth-mail.ts'].includes(selected ?? '') ? ['RESEND_API_KEY'] : [])]
  .flatMap(key => process.env[key] ? [[key, process.env[key]!]] : []))
const controller = new AbortController()
process.once('SIGINT', () => controller.abort()); process.once('SIGTERM', () => controller.abort())
const module = (name: string) => ['finite', 'resident', 'bundle', 'conversation', 'desktop', 'desktop-smoke'].includes(name) ? `evals/scenarios/${name}.ts` : name
if (operation === 'run') {
  const input = options['--input'] ? JSON.parse(await readFile(options['--input'], 'utf8')) : {}
  const result = await runExperiment({root: process.cwd(), scenario: module(selected), input, environment, hostSecrets: credentials(process.env), signal: controller.signal,
    onStart: directory => console.log(JSON.stringify({directory, status: 'preparing'})),
    ...(options['--browser-directory'] ? {browserDirectory: resolve(options['--browser-directory'])} : {}),
    ...(options['--desktop'] ? {desktop: {directory: options['--desktop'], node: options['--windows-node'] ?? 'C:\\Berry\\resources\\runtime\\node\\node.exe'}} : {}),
    ...(options['--resource'] ? {resource: options['--resource']} : {}),
    ...(options['--resource-wait-ms'] ? {waitResourceMs: Number(options['--resource-wait-ms'])} : {}),
    ...(options['--repetitions'] ? {repetitions: Number(options['--repetitions'])} : {}),
    ...(options['--timeout-ms'] ? {timeoutMs: Number(options['--timeout-ms'])} : {})})
  console.log(JSON.stringify({directory: result.directory, requested: result.requested, ...result.counts, consecutive: result.consecutive}, null, 2))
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
