import {execFile} from 'node:child_process'
import {createHash, randomBytes} from 'node:crypto'
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {availableParallelism} from 'node:os'
import {basename, join, resolve} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
import {parseArgs, promisify} from 'node:util'
import {downloadDistribution} from '../../../adapters/distribution/download.ts'
import {egressFilter, worldFilter, type EgressCounts, type FilterCounts} from './filter.ts'
import {judge, markdown, type SeatEvidence} from './report.ts'

// One invocation plays one team game and writes its evidence and report.
// The protocol and its pins are described in ../README.md.
const root = fileURLToPath(new URL('../../../', import.meta.url))
const bench = join(root, 'bench/antbench')
export const datasetCommit = '30470cdcb11dac66aed753525c6741af561082c6'
// python:3.12-slim as published on 2026-12-16; the world and the seats both start from it.
const baseImage = 'python@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016'
const loop = {maxRounds: 8, roundCalls: 600}
// The hosts a seat may reach to call its model; nothing else leaves the seat network.
const modelHosts: Readonly<Record<string, readonly string[]>> = {openrouter: ['openrouter.ai']}
const loopPrompt = 'Keep controlling your ant until observe says done. If it already says done, reply with one line and stop.'
// The seat runs exactly the source the selected commit holds.
const sources = ['runtime', 'host', 'server', 'adapters', 'utils', 'sdk/client', 'sdk/node/runtime.ts', 'sdk/python/berry/observations.json',
  'package.json', 'package-lock.json', 'distribution.yaml', 'mise.lock', 'scripts/dependencies.ts', 'bench/antbench/agent', 'bench/antbench/src']
const goals = [['boulder', 'carry a round boulder into a painted target patch'], ['tunnel', 'carry a log through a tunnel'], ['', 'carry a load past two walls']] as const

// Runs inside a seat: every TCP port of the gateway, a public address, a neighbour seat and name resolution.
// The dataset's tool looks for the world at 127.0.0.1:8000. A command an agent starts gets no
// launcher variables, so each seat forwards that address to the world relay and the tool works
// as the dataset ships it.
const forward = `import socket, sys, threading
def pipe(source, sink):
    try:
        while (data := source.recv(65536)): sink.sendall(data)
    except OSError: pass
    finally:
        for end in (source, sink):
            try: end.shutdown(socket.SHUT_RDWR)
            except OSError: pass
server = socket.create_server(('127.0.0.1', 8000))
while True:
    client, _ = server.accept()
    try: relay = socket.create_connection((sys.argv[1], 8000), timeout=10)
    except OSError:
        client.close()
        continue
    relay.settimeout(None)
    for pair in ((client, relay), (relay, client)): threading.Thread(target=pipe, args=pair, daemon=True).start()
`

const probe = `import asyncio, json, socket, sys
gateway, neighbour = sys.argv[1:]
async def reaches(host, port, limit, wait):
    async with limit:
        try:
            _, writer = await asyncio.wait_for(asyncio.open_connection(host, port), wait)
            writer.close()
            return True
        except Exception:
            return False
async def main():
    limit = asyncio.Semaphore(512)
    ports = await asyncio.gather(*(reaches(gateway, port, limit, 1) for port in range(1, 65536)))
    internet = await asyncio.gather(*(reaches(host, port, limit, 3) for host, port in (('1.1.1.1', 443), ('8.8.8.8', 53), ('9.9.9.9', 443))))
    try: socket.getaddrinfo('example.com', 80); names = True
    except OSError: names = False
    print(json.dumps({'gatewayPorts': [port + 1 for port, hit in enumerate(ports) if hit], 'internet': any(internet),
                      'neighbour': bool(neighbour) and await reaches(neighbour, 9999, limit, 3), 'resolvesNames': names}))
asyncio.run(main())`

const exec = promisify(execFile)
const sha256 = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex')
async function run(command: string, args: readonly string[], options: {cwd?: string; env?: NodeJS.ProcessEnv; input?: string; timeout?: number} = {}) {
  const child = exec(command, args as string[], {cwd: options.cwd, env: options.env, timeout: options.timeout ?? 600_000, maxBuffer: 64 << 20})
  if (options.input !== undefined) child.child.stdin!.end(options.input)
  return (await child).stdout.trim()
}
const docker = (args: readonly string[], options?: Parameters<typeof run>[2]) => run('docker', args, options)

async function agentImage(commit: string, dataset: string, base: string): Promise<string> {
  const tag = `berry-antbench:${commit.slice(0, 12)}-${datasetCommit.slice(0, 8)}-${base.slice(7, 19)}`
  if (await docker(['image', 'inspect', '--format', '{{.Id}}', tag]).catch(() => '')) return tag
  const lock = await run('git', ['-C', root, 'show', commit + ':mise.lock'])
  const node = /\[tools\.node\."platforms\.linux-x64"\]\s+checksum = "sha256:([0-9a-f]{64})"\s+url = "(https:\/\/nodejs\.org\/dist\/[^"]+)"/.exec(lock)
  if (!node) throw new Error('The selected commit pins no Linux x64 Node')
  await mkdir(join(bench, '.cache'), {recursive: true})
  const archive = join(bench, '.cache', node[1]!, basename(node[2]!))
  await downloadDistribution(node[2]!, node[1]!, archive, {signal: AbortSignal.timeout(300_000)})
  const stage = await mkdtemp(join(bench, '.cache', 'build-'))
  const container = await docker(['create', base, 'sleep', 'infinity'])
  try {
    await mkdir(join(stage, 'app')); await mkdir(join(stage, 'node'))
    await run('bash', ['-c', 'set -o pipefail; git -C "$1" archive "$2" -- "${@:4}" | tar -x -C "$3"', 'bash', root, commit, join(stage, 'app'), ...sources])
    await run('tar', ['-xzf', archive, '-C', join(stage, 'node'), '--strip-components=1'])
    // No host node_modules: npm verifies the lock's integrity hashes, without install scripts.
    await run(join(stage, 'node/bin/node'), ['--input-type=module', '-e',
      "import {installLockedDependencies, runtimeDependencyProjects} from './scripts/dependencies.ts'; "
      + "for (const project of ['', ...runtimeDependencyProjects]) await installLockedDependencies(process.cwd(), project, process.argv[1], {platform: 'linux', arch: 'x64'}); "
      + "await import('./bench/antbench/src/seat.ts')", join(stage, 'node/lib/node_modules/npm/bin/npm-cli.js')],
      {cwd: join(stage, 'app'), env: {...process.env, PATH: join(stage, 'node/bin') + ':' + process.env.PATH}, timeout: 900_000})
    await docker(['start', container])
    await docker(['exec', container, 'mkdir', '-p', '/opt/berry/app', '/opt/berry/node', '/opt/bin'])
    await docker(['cp', join(stage, 'app') + '/.', container + ':/opt/berry/app'])
    await docker(['cp', join(stage, 'node') + '/.', container + ':/opt/berry/node'])
    await docker(['cp', join(dataset, 'solo/bin/antbench'), container + ':/opt/bin/antbench'])
    await docker(['exec', container, 'bash', '-c', `set -eu
if ! ldconfig -p | grep -Fq libatomic.so.1; then
  apt-get -o Acquire::Retries=2 update -qq
  DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends libatomic1 >/dev/null
fi
useradd -m -u 4242 -s /bin/bash ant
chown -R root:root /opt && chmod -R go-w /opt && chmod 755 /opt/bin/antbench
mkdir -p /logs/berry /home/ant/work /home/ant/.antbench
chown -R ant: /logs/berry /home/ant
su ant -c '/opt/berry/node/bin/node --version' >/dev/null`], {timeout: 900_000})
    await docker(['commit', container, tag])
  } finally {
    await docker(['rm', '-f', container]).catch(() => {})
    await rm(stage, {recursive: true, force: true})
  }
  return tag
}

async function observe(world: string, token: string) {
  const answer = await fetch(`http://${world}:8000/v1/observe`, {headers: {authorization: 'Bearer ' + token}, signal: AbortSignal.timeout(10_000)})
  if (!answer.ok) throw new Error('World refused observe')
  return await answer.json() as {phase: string; done: boolean; timing: {sim_time: number; actual_sim_speed: number}}
}

async function keyUsage(): Promise<number | null> {
  try {
    const answer = await fetch('https://openrouter.ai/api/v1/key', {headers: {authorization: 'Bearer ' + process.env.OPENROUTER_API_KEY}, signal: AbortSignal.timeout(20_000)})
    const usage = (await answer.json() as {data?: {usage?: unknown}}).data?.usage
    return typeof usage === 'number' ? usage : null
  } catch {return null}
}

async function main() {
  const {values} = parseArgs({options: {
    dataset: {type: 'string'}, task: {type: 'string', default: 'antbench-ant-paper-gates'}, agents: {type: 'string', default: '10'},
    model: {type: 'string'}, provider: {type: 'string', default: 'openrouter'}, config: {type: 'string', default: '{}'},
    'loop-minutes': {type: 'string', default: '105'}, 'round-minutes': {type: 'string', default: '30'}, comms: {type: 'string', default: 'none'}, watch: {type: 'boolean', default: false}, reflex: {type: 'boolean', default: false}, culture: {type: 'boolean', default: false}, 'run-seconds': {type: 'string', default: '7800'}, 'game-seconds': {type: 'string'},
    'agent-env': {type: 'string', multiple: true, default: []}, 'model-host': {type: 'string', multiple: true}, 'agent-ca': {type: 'string'}, revision: {type: 'string', default: 'HEAD'},
  }})
  if (!values.dataset || !values.model) throw new Error('Usage: run.sh --dataset <antbench checkout> --model <provider model id> [--task <task>] [--config <json>]')
  const dataset = resolve(values.dataset), task = values.task, seats = Number(values.agents), config = JSON.parse(values.config) as Record<string, unknown>
  if (!Number.isSafeInteger(seats) || seats < 1 || seats > 32) throw new Error('--agents must be between 1 and 32')
  if (await run('git', ['-C', dataset, 'rev-parse', 'HEAD']) !== datasetCommit || await run('git', ['-C', dataset, 'status', '--porcelain']))
    throw new Error('The dataset checkout differs from its pinned clean revision ' + datasetCommit)
  const commit = await run('git', ['-C', root, 'rev-parse', '--verify', '--end-of-options', values.revision + '^{commit}'])
  const instruction = await readFile(join(dataset, 'tasks', task, 'instruction.md'), 'utf8')
  const worldEnv = await readFile(join(dataset, 'tasks', task, 'world.env'), 'utf8')
  const prompts = JSON.parse(await readFile(join(dataset, 'prompt-version.json'), 'utf8')) as {version: number; task_instruction_sha256: Record<string, string>}
  if (prompts.task_instruction_sha256[`tasks/${task}/instruction.md`] !== sha256(instruction)) throw new Error('The task instruction differs from its recorded prompt version')
  if (!await docker(['image', 'inspect', '--format', '{{.Id}}', baseImage]).catch(() => '')) await docker(['pull', '-q', baseImage])
  const base = await docker(['image', 'inspect', '--format', '{{.Id}} {{index .RepoDigests 0}}', baseImage])
  const image = await agentImage(commit, dataset, base.split(' ')[0]!)

  const id = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z-' + randomBytes(3).toString('hex')
  const out = join(bench, 'results', `${id}-${task}`)
  await mkdir(join(out, 'world'), {recursive: true}); await mkdir(join(out, 'seats'))
  const names = {world: `antbench-${id}-world`, worldNet: `antbench-${id}-world`, seatNet: `antbench-${id}-seats`, seat: (i: number) => `antbench-${id}-seat-${i}`}
  const tokens = Array.from({length: seats}, () => randomBytes(32).toString('base64url'))
  const launched = Date.now(), loopUntil = launched + Number(values['loop-minutes']) * 60_000, runDeadline = launched + Number(values['run-seconds']) * 1000
  const goal = goals.find(([word]) => task.includes(word))![1]
  const first = `You control one ant of a team that must ${goal} together.\n\n${instruction}`
  const rounds = {...loop, roundTimeoutMs: Number(values['round-minutes']) * 60_000}
  if (values.comms !== 'none' && values.comms !== 'text') throw new Error('--comms is none or text')
  // The dataset's own cap: its entrypoint stops the world at this much game time.
  const gameSeconds = values['game-seconds'] === undefined ? null : Number(values['game-seconds'])
  if (gameSeconds !== null && !(Number.isSafeInteger(gameSeconds) && gameSeconds > 0)) throw new Error('--game-seconds is a positive whole number')
  const routine = values.comms === 'text' ? 'ant_signals' : 'ant'
  // The watch reads the ant's records every two minutes; six stalled minutes end the turn, at most once in ten.
  const watch = values.watch ? {everyMs: 120_000, stalledChecks: 3, quietMs: 600_000} : undefined
  if (values.watch && values.reflex) throw new Error('--watch and --reflex are separate conditions')
  // A learning seat rewrites its lessons every 150 moves, about every four minutes.
  const reflex = values.reflex ? {periodMoves: 150, rewriteMs: 120_000} : undefined
  if (values.culture && (values.watch || values.reflex)) throw new Error('--culture is a condition of its own')
  // Rules are measured in windows of 90 s; the interpreter runs in slices of four minutes.
  const culture = values.culture ? {windowMs: 90_000, sliceMs: 240_000, reviseMs: 180_000, margin: 0.05} : undefined
  const input = {routine, task: first, until: loopUntil, ...rounds, config, ...(watch && {watch}), ...(reflex && {reflex}), ...(culture && {culture})}
  const egressHosts = values['model-host'] ?? modelHosts[values.provider]
  if (!egressHosts?.length) throw new Error('Name the model hosts of this provider with --model-host')
  const via = process.env.HTTPS_PROXY ?? process.env.https_proxy
  const cpus = availableParallelism()
  const manifest = {
    id, task, seats, launchedUtc: new Date(launched).toISOString(), berryCommit: commit, datasetCommit, promptVersion: prompts.version,
    instructionSha256: sha256(instruction), firstMessageSha256: sha256(first), loopPrompt,
    comms: values.comms, watch: watch ?? null, reflex: reflex ?? null, culture: culture ?? null, gameSeconds,
    ...(culture && {culturePromptSha256: Object.fromEntries(await Promise.all(['revise.md', 'culture.mjs'].map(async file => [file, sha256(await run('git', ['-C', root, 'show', `${commit}:bench/antbench/agent/${file}`]))])))}),
    ...(reflex && {reflexPromptSha256: Object.fromEntries(await Promise.all(['move.md', 'lessons.md', 'reflex.mjs'].map(async file => [file, sha256(await run('git', ['-C', root, 'show', `${commit}:bench/antbench/agent/${file}`]))])))}),
    ...(watch && {watchPromptSha256: sha256(await run('git', ['-C', root, 'show', commit + ':bench/antbench/agent/progress.md']))}), agentPromptSha256: sha256(await run('git', ['-C', root, 'show', `${commit}:bench/antbench/agent/${routine}.md`])),
    worldEnv, provider: values.provider, model: values.model, config, loop: {untilUtc: new Date(loopUntil).toISOString(), ...rounds},
    egressHosts, egressViaHostProxy: Boolean(via),
    runDeadlineUtc: new Date(runDeadline).toISOString(), baseImage: base, agentImage: image, hostCpus: cpus,
    worldCpus: cpus > 1 ? '0' : 'shared', seatCpus: cpus > 1 ? `1-${cpus - 1}` : 'shared',
    agentEnvNames: values['agent-env'].map(pair => pair.split('=', 1)[0]), agentCa: Boolean(values['agent-ca']),
  }
  await writeFile(join(out, 'manifest.json'), JSON.stringify(manifest, null, 1) + '\n')
  const counts: FilterCounts = {relayed: {}, refused: {}}
  const usageBefore = values.provider === 'openrouter' ? await keyUsage() : null
  const egressCounts: EgressCounts = {tunnelled: {}, refused: {}}
  let filter: ReturnType<typeof worldFilter> | undefined, egress: ReturnType<typeof egressFilter> | undefined
  const guard: string[][] = []
  const timeline: object[] = []
  let minimumSimSpeed: number | null = null
  try {
    // The world shares no network with the seats; seats cannot reach each other or the internet.
    // Their network leads only to this launcher's world relay and model tunnel.
    await docker(['network', 'create', '--internal', names.worldNet])
    await docker(['network', 'create', '--internal', '-o', 'com.docker.network.bridge.enable_icc=false', names.seatNet])
    const gateway = await docker(['network', 'inspect', '--format', '{{(index .IPAM.Config 0).Gateway}}', names.seatNet])
    // Services of this host that listen on every address would otherwise be open to the seats.
    const bridge = ['INPUT', '-i', 'br-' + (await docker(['network', 'inspect', '--format', '{{.Id}}', names.seatNet])).slice(0, 12)]
    for (const rule of [[...bridge, '-j', 'DROP'], [...bridge, '-p', 'tcp', '-d', gateway, '-m', 'multiport', '--dports', '8000,8001', '-j', 'ACCEPT']]) {
      await run('iptables', ['-I', ...rule])
      guard.push(rule)
    }
    await docker(['run', '-d', '--name', names.world, '--network', names.worldNet, ...(cpus > 1 ? ['--cpuset-cpus', '0'] : []),
      ...tokens.flatMap((_, i) => ['-e', `ANT_TOKEN_${i}`]), '-e', 'ANTBENCH_OUT=/out', ...(values.comms === 'none' ? [] : ['-e', 'ANT_COMMS=' + values.comms]), ...(gameSeconds === null ? [] : ['-e', 'ANT_STOP_AFTER_S=' + gameSeconds]), '-v', dataset + ':/bench:ro', '-v', join(out, 'world') + ':/out',
      baseImage, 'bash', '/bench/world/entrypoint.sh', task], {env: {...process.env, ...Object.fromEntries(tokens.map((token, i) => [`ANT_TOKEN_${i}`, token]))}})
    const world = await docker(['inspect', '--format', '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}', names.world])
    for (let attempt = 0; ; attempt++) {
      if (await observe(world, tokens[0]!).then(() => true, () => false)) break
      if (attempt > 60) throw new Error('The world did not start')
      await delay(500)
    }
    filter = worldFilter({host: world, port: 8000}, counts)
    await new Promise<void>((done, fail) => filter!.once('error', fail).listen(8000, gateway, done))
    egress = egressFilter(new Set(egressHosts), via ? new URL(via) : undefined, egressCounts)
    await new Promise<void>((done, fail) => egress!.once('error', fail).listen(8001, gateway, done))
    const env = [`ANTBENCH_URL=http://${gateway}:8000`, `HTTPS_PROXY=http://${gateway}:8001`, `NO_PROXY=${gateway},localhost,127.0.0.1`, 'NODE_USE_ENV_PROXY=1', ...values['agent-env'].map(pair => pair.replaceAll('{gateway}', gateway))]
    for (let i = 0; i < seats; i++) {
      await docker(['run', '-d', '--name', names.seat(i), '--network', names.seatNet, ...(cpus > 1 ? ['--cpuset-cpus', `1-${cpus - 1}`] : []),
        '--memory', '2g', '--workdir', '/home/ant/work', image, 'sleep', 'infinity'])
      await docker(['exec', '-d', names.seat(i), 'python3', '-I', '-c', forward, gateway])
      if (values['agent-ca']) {
        await docker(['cp', resolve(values['agent-ca']), names.seat(i) + ':/etc/berry-agent-ca.crt'])
        await docker(['exec', names.seat(i), 'chmod', '644', '/etc/berry-agent-ca.crt'])
      }
      await docker(['exec', '-i', '-u', 'ant', names.seat(i), 'sh', '-c', 'umask 077; cat > /home/ant/.antbench/token'], {input: tokens[i] + '\n'})
      await docker(['exec', '-i', '-u', 'ant', names.seat(i), 'sh', '-c', 'cat > /logs/berry/seat.json'], {input: JSON.stringify(
        {workspace: '/home/ant/work', logs: '/logs/berry', provider: values.provider, model: values.model, deadline: runDeadline, input})})
    }
    // Measured from inside a seat before play: what it can reach besides the two launcher ports.
    const neighbour = seats > 1 ? await docker(['inspect', '--format', '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}', names.seat(1)]) : ''
    if (neighbour) await docker(['exec', '-d', '-u', 'ant', names.seat(1), 'timeout', '170', 'python3', '-I', '-m', 'http.server', '9999', '--directory', '/var/empty'])
    const reach = JSON.parse(await docker(['exec', '-u', 'ant', names.seat(0), 'python3', '-I', '-c', probe, gateway, neighbour], {timeout: 150_000})) as
      {gatewayPorts: number[]; internet: boolean; neighbour: boolean; resolvesNames: boolean}
    // Each seat's tool must reach the world from a bare environment, as an agent's command runs it.
    const toolWorks = await Promise.all(tokens.map((_, i) => docker(['exec', '-u', 'ant', names.seat(i), 'env', '-i', 'HOME=/home/ant', 'PATH=/usr/local/bin:/usr/bin:/bin',
      '/opt/bin/antbench', 'observe'], {timeout: 30_000}).then(answer => JSON.parse(answer).phase === 'waiting', () => false)))
    await writeFile(join(out, 'isolation.json'), JSON.stringify({...reach, toolWorks}, null, 1) + '\n')
    if (toolWorks.includes(false)) throw new Error('A seat cannot reach the world with its tool: ' + JSON.stringify(toolWorks))
    if (reach.internet || reach.neighbour || reach.gatewayPorts.join() !== '8000,8001')
      throw new Error('A seat can reach more than the world relay and the model tunnel: ' + JSON.stringify(reach))
    await Promise.all(tokens.map((_, i) => docker(['exec', '-d', '-u', 'ant', '-e', 'HOME=/home/ant', ...env.flatMap(pair => ['-e', pair]), names.seat(i), 'bash', '-c',
      'cd /home/ant/work; /opt/berry/node/bin/node /opt/berry/app/bench/antbench/src/seat.ts /logs/berry/seat.json >/logs/berry/stdout.log 2>/logs/berry/stderr.log & echo $! >/logs/berry/pid; wait $!; echo $? >/logs/berry/exit'])))
    console.log(`Game ${id}: ${seats} seats on ${task}; evidence in ${out}`)

    for (let tick = 0; ; tick++) {
      await delay(10_000)
      const running = await docker(['inspect', '--format', '{{.State.Running}}', names.world]) === 'true'
      const seen = running ? await observe(world, tokens[0]!).catch(() => null) : null
      const exited = tick % 6 ? undefined : (await Promise.all(tokens.map((_, i) =>
        docker(['exec', names.seat(i), 'cat', '/logs/berry/exit']).then(() => i, () => -1)))).filter(i => i >= 0)
      if (seen) {
        if (seen.phase === 'running') minimumSimSpeed = Math.min(minimumSimSpeed ?? Infinity, seen.timing.actual_sim_speed)
        timeline.push({at: Date.now(), phase: seen.phase, done: seen.done, simTime: seen.timing.sim_time, simSpeed: seen.timing.actual_sim_speed, ...(exited && {exitedSeats: exited})})
        if (exited) console.log(`${seen.phase} ${seen.timing.sim_time.toFixed(0)} s, done ${seen.done}, exited seats [${exited}]`)
      }
      if (!running) break
      if (Date.now() > runDeadline) {console.log('Run deadline reached; stopping the world'); break}
    }
  } finally {
    filter?.close(); egress?.close()
    await docker(['logs', names.world]).then(log => writeFile(join(out, 'world', 'world.log'), log + '\n'), () => {})
    // Seats still running after the world has gone are stopped by their own signal handler.
    await Promise.all(tokens.map((_, i) => docker(['exec', '-u', 'ant', names.seat(i), 'sh', '-c', '[ -e /logs/berry/exit ] || kill -TERM "$(cat /logs/berry/pid)"']).catch(() => {})))
    await delay(15_000)
    for (let i = 0; i < seats; i++) {
      await docker(['cp', names.seat(i) + ':/logs/berry', join(out, 'seats', String(i))]).catch(() => {})
      await run('sh', ['-c', 'docker exec "$1" tar -czf - -C /home/ant work > "$2"', 'sh', names.seat(i), join(out, 'seats', i + '-work.tar.gz')]).catch(() => {})
    }
    await docker(['rm', '-f', names.world, ...tokens.map((_, i) => names.seat(i))]).catch(() => {})
    for (const rule of guard) await run('iptables', ['-D', ...rule]).catch(() => {})
    await docker(['network', 'rm', names.worldNet, names.seatNet]).catch(() => {})
    await writeFile(join(out, 'timeline.jsonl'), timeline.map(sample => JSON.stringify(sample)).join('\n') + '\n')
    await writeFile(join(out, 'filter.json'), JSON.stringify({world: counts, egress: egressCounts}, null, 1) + '\n')
  }

  const result = await readFile(join(out, 'world', 'result.json'), 'utf8').then(JSON.parse, () => null)
  // A second process on the pristine image replays the transcript and derives
  // the config the task's settings must have produced, as the solo verifier does.
  const replay = result === null ? {error: 'no result'} : await docker(['run', '--rm', '--network', 'none', '-v', dataset + ':/bench:ro', '-v', join(out, 'world') + ':/out:ro',
    baseImage, 'python3', '-I', '-S', '-B', '-c', `import json, math, sys
sys.path.insert(0, '/bench/world/antbench')
import continuous_world as cw
from continuous_world import ContinuousRun, verify_file
def progress(path):
    # How near the load came to its goal, as a share of the way from its start, and the gates it cleared.
    with open(path) as f:
        config = json.loads(next(f))['config']
        scene = cw.configured_scene(config['task'], config['randomized'], config['seed'], randomize_walls=config.get('randomize_walls', True),
                                    initial_pose=config.get('initial_pose'), gap_width=config.get('gap_width'))
        env = cw.AntEnv(config['n_ants'], config['load_weight'], scene=scene, comms=config.get('comms', 'none'), text_limit=config.get('text_limit', 256),
                        spawn=config.get('spawn', 'scene'), action_frame=config.get('action_frame'), steering=config.get('steering', 'any'))
        env.max_steps = config.get('max_steps', 4000)
        env.reset(config['seed'], observations=False)
        goal, actions = env.scene.goal, {i: cw.Action() for i in range(env.n_ants)}
        away = lambda: math.hypot(env.pose[0] - goal[0], env.pose[1] - goal[1])
        far = nearest = away(); gates = sum(env.passed)
        for line in f:
            record = json.loads(line)
            if record.get('type') != 'tick': break
            changed = record['applied']
            for j in range(0, len(changed), 5): actions[changed[j]] = env.bind_action(changed[j], cw.decode(changed[j + 2]))
            env.step(actions, observations=False)
            nearest = min(nearest, away()); gates = max(gates, sum(env.passed))
    return {'wayToGoal': round(1 - nearest / far, 4), 'gates': gates, 'gatesTotal': len(env.passed)}
settings = dict(line.strip().split('=', 1) for line in open('/bench/tasks/${task}/world.env') if line.strip() and not line.startswith('#'))
settings['ANT_COUNT'] = '${seats}'
${values.comms === 'none' ? '' : `settings['ANT_COMMS'] = '${values.comms}'`}
header = json.loads(open('/out/episode.jsonl').readline())
replay = verify_file('/out/episode.jsonl')
print(json.dumps({'verified': replay['verified'], 'success': replay['success'], 'ticks': replay['ticks'], 'runId': header.get('run_id'), 'progress': progress('/out/episode.jsonl'),
                  'expectedConfig': header.get('config') == ContinuousRun(start_clock=False, settings=settings).config}))`]).then(JSON.parse, error => ({error: String(error.stderr ?? error).trim().split('\n').at(-1)}))
  await writeFile(join(out, 'replay.json'), JSON.stringify(replay, null, 1) + '\n')
  const evidence: SeatEvidence[] = await Promise.all(tokens.map(async (_, i) => {
    const directory = join(out, 'seats', String(i))
    const summary = await readFile(join(directory, 'summary.json'), 'utf8').then(JSON.parse, () => ({}))
    const exit = await readFile(join(directory, 'exit'), 'utf8').then(Number, () => null)
    return {exit, startedAt: summary.startedAt, endedAt: summary.endedAt, outcome: summary.outcome?.status, error: summary.error,
      rounds: summary.outcome?.value?.rounds}
  }))
  const usageAfter = usageBefore === null ? null : await keyUsage()
  const report = {...judge({result, replay, seats: evidence, loopUntil, minimumSimSpeed, refusedRoutes: {...counts.refused, ...egressCounts.refused}}),
    progress: replay.progress ?? null, minimumSimSpeed, keyUsageUsd: usageBefore !== null && usageAfter !== null ? Number((usageAfter - usageBefore).toFixed(4)) : null}
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 1) + '\n')
  await writeFile(join(out, 'report.md'), markdown(report, manifest))
  console.log(`${report.success ? 'success' : 'no success'}; evidence ${report.validity}; ${join(out, 'report.md')}`)
}

if (import.meta.main) await main()
