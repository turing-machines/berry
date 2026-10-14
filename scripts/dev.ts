import {spawn} from 'node:child_process'
import {readFile, mkdir, writeFile} from 'node:fs/promises'
import {join, resolve, win32} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {parseEnv} from 'node:util'
import {prepareDesktop, hostPath, windowsPath, windowsArgument} from '../evals/windows/platform.ts'
import {developmentAccount, developmentAssembly} from './cloud-development.ts'

const args = process.argv.slice(2)
let instance = 'default', port = '8788', desktop = resolve('clients/desktop/release/win-unpacked'), cloudOnly = false, stripeFile: string | undefined
for (let index = 0; index < args.length; index++) {
  const arg = args[index]
  if (arg === '--cloud-only') cloudOnly = true
  else if (['--instance', '--port', '--desktop', '--stripe-env'].includes(arg!) && args[index + 1]) {
    const value = args[++index]!
    if (arg === '--instance') instance = value
    if (arg === '--port') port = value
    if (arg === '--desktop') desktop = resolve(value)
    if (arg === '--stripe-env') stripeFile = value
  } else throw new Error('Usage: npm run dev -- [--cloud-only] [--instance NAME] [--port PORT] [--desktop DIRECTORY] [--stripe-env FILE]')
}
if (!/^[a-z][a-z0-9-]{0,31}$/.test(instance) || !/^\d{4,5}$/.test(port)) throw new Error('Invalid development instance or port')
const environment: NodeJS.ProcessEnv = {...process.env, BERRY_CLOUD_DEV_PORT: port, BERRY_CLOUD_DEV_STRIPE: '',
  BERRY_CLOUD_DEV_MACHINE_SOURCE: process.cwd()}
if (stripeFile) {
  const parsed = parseEnv(await readFile(stripeFile, 'utf8'))
  for (const key of ['STRIPE_SECRET_KEY', 'STRIPE_PUBLISHABLE_KEY', 'BERRY_CLOUD_STRIPE_WEBHOOK_SECRET']) if (parsed[key]) environment[key] = parsed[key]
  environment.BERRY_CLOUD_DEV_STRIPE = 'test'
}
const stop = new AbortController()
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => stop.abort())
type Ready = {contract: string; id: string; pid: number; origin: string; connection: string}
const readyFile = resolve('cloud/.state/development', instance, 'ready.json')
const readReady = () => readFile(readyFile, 'utf8').then(value => JSON.parse(value) as Ready).catch(error => {if (error.code !== 'ENOENT') throw error})
let ready = await readReady(), cloud: ReturnType<typeof spawn> | undefined, cloudExit: Promise<number | null> | undefined
if (ready?.contract === 'berry-cloud-development-v1' && ready.origin === `http://127.0.0.1:${port}`) {
  try {
    const response = await fetch(ready.origin + '/__dev/status', {signal: AbortSignal.timeout(3000)})
    const observed = await response.json() as {id: string; instance: string}
    if (!response.ok || observed.id !== ready.id || observed.instance !== instance) ready = undefined
  } catch {ready = undefined}
} else ready = undefined
if (ready) {
  if (stripeFile) throw new Error('Configure Stripe in the running development service; an attached desktop cannot replace its environment')
  console.log(`Using running development Cloud: ${ready.origin}/__dev. Closing this launcher will leave Cloud running.`)
} else {
  cloud = spawn(process.execPath, ['scripts/dev.ts', instance], {cwd: resolve('cloud'), env: environment, stdio: 'inherit'})
  cloudExit = new Promise<number | null>((resolve, reject) => {cloud!.once('exit', resolve); cloud!.once('error', reject)})
}
let job: ReturnType<typeof spawn> | undefined, jobExit: Promise<number | null> | undefined
try {
  const deadline = Date.now() + 120000
  while (!ready) {
    stop.signal.throwIfAborted()
    if (cloud!.exitCode !== null) throw new Error('Development Cloud failed before readiness')
    const value = await readReady()
    if (value && value.pid === cloud!.pid && value.contract === 'berry-cloud-development-v1') ready = value
    if (Date.now() >= deadline) throw new Error('Development Cloud startup deadline exceeded')
    if (!ready) await delay(100)
  }
  if (!cloudOnly) {
    const runtime = await prepareDesktop(process.cwd(), desktop, process.env.BERRY_WINDOWS_NODE ?? 'C:\\Berry\\resources\\runtime\\node\\node.exe', resolve('clients/app/node_modules'))
    const directory = hostPath(win32.join(runtime.root, 'development', ready.id)), profile = join(directory, 'profile')
    await mkdir(directory, {recursive: true})
    await developmentAccount(profile, ready.origin)
    const assembly = await developmentAssembly(directory, ready.connection), configuration = join(directory, 'launch.json')
    await writeFile(configuration, JSON.stringify({executable: runtime.executable, profile: windowsPath(profile), assembly: windowsPath(assembly)}), {mode: 0o600})
    const command = [runtime.node, windowsPath(resolve('scripts/dev-desktop.mjs')), windowsPath(configuration)].map(windowsArgument).join(' ')
    // Existing Job Object owns this desktop and every backend descendant. Losing
    // the lifetime pipe closes only this development application's process tree.
    job = spawn(hostPath(runtime.job), ['43200000', windowsPath(directory), command], {stdio: ['pipe', 'inherit', 'inherit']})
    jobExit = new Promise<number | null>((resolve, reject) => {job!.once('exit', resolve); job!.once('error', reject)})
    console.log(`Isolated development desktop: ${profile}`)
    console.log('Create an account in Berry, verify it in the local mailbox, sign in, then open Account → Manage account → Connection details → Apply Cloud models. Home opens Cloud probe.')
  }
  if (cloudExit || jobExit) await Promise.race([...(cloudExit ? [cloudExit] : []), ...(jobExit ? [jobExit] : []), new Promise<void>(resolve => {if (stop.signal.aborted) resolve(); else stop.signal.addEventListener('abort', () => resolve(), {once: true})})])
} catch (error) {if (!stop.signal.aborted) {console.error((error as Error).message); process.exitCode = 1}}
finally {
  try {job?.stdin?.end(); if (jobExit) await jobExit.catch(() => {})}
  finally {
    if (cloud?.exitCode === null) cloud.kill('SIGTERM')
    if (cloudExit) {
      const code = await cloudExit
      if (code !== 0 && !stop.signal.aborted) process.exitCode = 1
    }
  }
}
