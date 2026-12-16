import {spawn} from 'node:child_process'
import {existsSync, readFileSync} from 'node:fs'
import {availableParallelism, homedir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import limits from '../evals/host/limits.json' with {type: 'json'}

export function workloadWorkers(): number {
  const maximum = limits.cpu.maximumWorkers
  const admitted = Number(process.env.BERRY_WORKLOAD_WORKERS ?? maximum)
  if (!Number.isSafeInteger(admitted) || admitted < 1) throw new Error('BERRY_WORKLOAD_WORKERS must be a positive integer')
  // The native runner's Job Object limits CPU time, not processor affinity.
  // availableParallelism alone therefore reports the entire Windows host.
  const capacity = process.platform === 'win32' && process.env.GITEA_ACTIONS === 'true'
    ? Math.max(1, Math.floor(limits.windows.maximumCpus)) : availableParallelism()
  return Math.min(maximum, admitted, capacity)
}

// Direct entrypoints and npm's shell use the same host. Descendants already
// inside its cgroup inherit the reservation instead of acquiring it twice.
export async function guardWorkload(): Promise<void> {
  if (process.platform !== 'linux') return
  const config = process.env.BERRY_WORKLOAD_CONFIG ?? join(homedir(), '.config/berry/workloads.json')
  if (!existsSync(config) || readFileSync('/proc/self/cgroup', 'utf8').includes('/berry-workloads.service/work/')) return
  const selected = JSON.parse(readFileSync(config, 'utf8')) as {client: string}
  const child = spawn('/usr/bin/python3', [selected.client, process.execPath, ...process.execArgv, ...process.argv.slice(1)], {stdio: 'inherit'})
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => child.kill(signal))
  const code = await new Promise<number>((resolve, reject) => {child.once('error', reject); child.once('exit', code => resolve(code ?? 125))})
  process.exit(code)
}

if (import.meta.main) {
  const command = process.argv.slice(2)
  if (command[0] === '--') command.shift()
  if (command[0] === '--status') {
    const config = process.env.BERRY_WORKLOAD_CONFIG ?? join(homedir(), '.config/berry/workloads.json')
    if (!existsSync(config)) {console.log(JSON.stringify({configured: false})); process.exit(0)}
    const selected = JSON.parse(readFileSync(config, 'utf8')) as {windowsDirectory: string; socket: string}
    const read = (name: string) => {try {return JSON.parse(readFileSync(join(selected.windowsDirectory, name), 'utf8').replace(/^\uFEFF/, ''))} catch {return null}}
    const host = read('host.json'), sample = read('latest.json')
    console.log(JSON.stringify({configured: true, running: existsSync(selected.socket) && !host?.stopped && Date.now() - host?.unixMs < 6000,
      journal: selected.windowsDirectory, host, lastTemperature: sample && {time: sample.time, cpuC: sample.cpuC, gpuC: sample.gpuLenovoC,
        cpuFanRpm: sample.cpuFanRpm, gpuFanRpm: sample.gpuFanRpm, ageSeconds: (Date.now() - sample.unixMs) / 1000}}, null, 2))
    process.exit(0)
  }
  if (!command.length) throw new Error('Usage: node scripts/workload.ts -- command [arguments]')
  const client = fileURLToPath(new URL('../evals/host/client.py', import.meta.url))
  const child = spawn('/usr/bin/python3', [client, ...command], {stdio: 'inherit'})
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => child.kill(signal))
  process.exitCode = await new Promise<number>((resolve, reject) => {child.once('error', reject); child.once('exit', code => resolve(code ?? 125))})
}
