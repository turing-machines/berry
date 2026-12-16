import {readFile} from 'node:fs/promises'
import {dirname, join, resolve} from 'node:path'
import {alive} from '../evals/nightly/process.ts'

const args = process.argv.slice(2)
const operation = args.shift(), selected = args.shift()
const allowed: Record<string, readonly string[]> = {
  plan: ['--cases'], status: [],
  suite: ['--input', '--repetitions', '--resource', '--resource-wait-ms', '--browser-directory', '--output', '--cases'],
  qualify: ['--browser-directory', '--output', '--check', '--cases'],
  resume: ['--browser-directory', '--output'],
  assess: ['--scenario'],
  run: ['--input', '--repetitions', '--timeout-ms', '--resource', '--resource-wait-ms', '--browser-directory', '--output'],
}
if (!operation || !Object.hasOwn(allowed, operation) || !selected) throw new Error('Usage: npm run eval -- run <scenario.ts> | assess <trial-directory> | plan <suite.json> | suite <suite.json> | qualify <suite.json> [--output new-directory] | resume <qualification-directory> | status <directory>. See evals/README.md.')
const options: Record<string, string> = {}
while (args.length) {
  const key = args.shift()!, value = args.shift()
  if (!value || key in options) throw new Error('Invalid evaluation option: ' + key)
  if (!allowed[operation]!.includes(key)) throw new Error('Option is not valid for ' + operation + ': ' + key)
  options[key] = value
}
if (options['--check'] && !['suite', 'full'].includes(options['--check'])) throw new Error('--check requires suite or full')
if (operation === 'status') {
  const directory = resolve(selected)
  const read = (name: string) => readFile(join(directory, name), 'utf8').then(JSON.parse).catch(error => {if (error.code !== 'ENOENT') throw error})
  const report = await read('qualification.json') ?? await read('experiment.json') ?? await read('report.json')
  if (!report) throw new Error('No qualification, experiment or trial report: ' + directory)
  const ownerAlive = report.owner ? await alive(report.owner) : undefined
  // Only an unfinished record becomes interrupted when its original supervisor is gone.
  const interrupted = ownerAlive === false && ['preparing', 'waiting-for-resource', 'running'].includes(report.status)
  console.log(JSON.stringify({directory, ...report, ...(ownerAlive === undefined ? {} : {ownerAlive}),
    ...(interrupted ? {status: 'interrupted', recordedStatus: report.status, observation: 'The original supervisor no longer exists; its files are retained unchanged.'} : {})}, null, 2))
} else if (operation === 'plan') {
  const {planSuite, readSuite} = await import('../evals/suite.ts')
  const suite = await readSuite(process.cwd(), selected, options['--cases']?.split(','))
  console.log(JSON.stringify(await planSuite(process.cwd(), suite), null, 2))
} else await execute(operation, selected)

// Admission precedes loading the code or credentials that can execute a trial.
async function execute(operation: string, selected: string) {
  const {guardWorkload} = await import('./workload.ts')
  await guardWorkload()
  const controller = new AbortController()
  process.once('SIGINT', () => controller.abort()); process.once('SIGTERM', () => controller.abort())
  const {credentials} = await import('../evals/evidence.ts')
  const hostSecrets = credentials(process.env)
  if (operation === 'qualify' || operation === 'resume') {
    const {qualify} = await import('../evals/qualification.ts')
    const {qualificationReporter} = await import('./eval-reporter.ts')
    const reporter = qualificationReporter(value => console.log(JSON.stringify(value)))
    const previous = operation === 'resume' ? JSON.parse(await readFile(join(resolve(selected), 'qualification.json'), 'utf8')) : undefined
    const result = await qualify({root: process.cwd(), suite: previous?.suite ?? selected, signal: controller.signal, hostSecrets,
      ...(options['--check'] ? {check: options['--check'] as 'suite' | 'full'} : {}),
      ...(options['--cases'] ? {cases: options['--cases'].split(',')} : {}),
      ...(previous ? {resume: resolve(selected)} : {}),
      ...(options['--output'] ? {directory: options['--output']} : {}),
      ...(options['--browser-directory'] ? {browserDirectory: resolve(options['--browser-directory'])} : {}),
      onProgress: reporter.progress})
    reporter.complete(result.directory, result.report)
    process.exitCode = result.report.status === 'pass' ? 0 : 1
    return
  }
  const environment = Object.fromEntries(['OPENROUTER_API_KEY', 'ANTHROPIC_API_KEY', 'SERPER_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY',
    ...(selected === 'evals/scenarios/resend-receiving.ts' ? ['RESEND_API_KEY'] : [])]
    .flatMap(key => process.env[key] ? [[key, process.env[key]!]] : []))
  const module = (name: string) => ['finite', 'resident'].includes(name) ? `evals/scenarios/${name}.ts` : name
  const {recordDirectory, runExperiment} = await import('../evals/runner.ts')
  if (operation === 'run' || operation === 'suite') {
    const {scenarioInput} = await import('../evals/scenario.ts')
    const {readSuite} = await import('../evals/suite.ts')
    const input = scenarioInput(options['--input'] ? JSON.parse(await readFile(options['--input'], 'utf8')) : undefined)
    const selectedSuite = operation === 'suite' ? await readSuite(process.cwd(), selected, options['--cases']?.split(',')) : undefined
    const result = await runExperiment({root: process.cwd(), scenario: selectedSuite?.cases[0]?.scenario ?? module(selected), input, environment, hostSecrets, signal: controller.signal,
      ...(selectedSuite ? {cases: selectedSuite.cases.map(item => ({...item, input: {...input, ...item.input}})), controlledOnly: true, stopOnFailure: true} : {}),
      ...(options['--output'] ? {directory: await recordDirectory(process.cwd(), 'experiments', options['--output'])} : {}),
      onProgress: (directory, state) => console.log(JSON.stringify({directory, ...state})),
      ...(options['--browser-directory'] ? {browserDirectory: resolve(options['--browser-directory'])} : {}),
      ...(options['--resource'] ? {resource: options['--resource']} : {}),
      ...(options['--resource-wait-ms'] ? {waitResourceMs: Number(options['--resource-wait-ms'])} : {}),
      ...(options['--repetitions'] ? {repetitions: Number(options['--repetitions'])} : {}),
      ...(options['--timeout-ms'] ? {timeoutMs: Number(options['--timeout-ms'])} : {})})
    console.log(JSON.stringify({directory: result.directory, status: result.status, requested: result.requested, ...result.counts, cases: result.cases,
      failures: result.trials.filter(trial => trial.status !== 'pass').slice(0, 4).map(trial => ({scenario: trial.scenario,
        reportPath: join(result.directory, trial.directory, 'report.json'), status: trial.status,
        errors: trial.errors.slice(0, 2).map(error => ({phase: error.phase, message: error.message.slice(0, 4096)}))}))}, null, 2))
    process.exitCode = result.status === 'pass' ? 0 : 1
    return
  }
  const {runTrial} = await import('../evals/trial.ts')
  const {readPackageCase} = await import('../evals/suite.ts')
  const {snapshot, verifySource} = await import('../evals/snapshot.ts')
  const original = resolve(selected), manifest = JSON.parse(await readFile(join(original, 'manifest.json'), 'utf8'))
  const directory = await recordDirectory(process.cwd(), 'experiments')
  let source, harness, gradingRevision
  if (manifest.subject && !options['--scenario']) {
    const captured = resolve(original, manifest.source.directory)
    source = {...JSON.parse(await readFile(join(dirname(captured), 'source.json'), 'utf8')), directory: captured}
    if (source.hash !== manifest.source.hash) throw new Error('Trial and captured package source differ')
    await verifySource(source)
    const {evaluationWorker, packageGradingRevision} = await import('../evals/package.ts')
    harness = await evaluationWorker()
    gradingRevision = packageGradingRevision(source, harness.identity)
  } else source = await snapshot(process.cwd(), join(directory, 'source'))
  const report = await runTrial(source, join(directory, 'assessment'), {environment, hostSecrets, signal: controller.signal,
    ...(harness && gradingRevision ? {scenario: await readPackageCase(source.directory, manifest.scenario), harness, gradingRevision, subject: manifest.subject, input: manifest.input, reviewers: manifest.reviewers}
      : {scenario: module(options['--scenario'] ?? manifest.scenario)}),
    ...(manifest.models && {models: manifest.models}),
    ...(manifest.executionProfile ? {executionProfile: manifest.executionProfile} : {})}, original)
  console.log(JSON.stringify({directory, report}, null, 2))
  process.exitCode = report.status === 'pass' ? 0 : 1
}
