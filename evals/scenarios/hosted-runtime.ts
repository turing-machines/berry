import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {scenario} from '../scenario.ts'

type Report = {image: string; errors: string[]; containers: {id: string; image: string; limits: Record<string, unknown>}[];
  cleanup: {id: string; state: {Running: boolean; Pid: number; OOMKilled: boolean; ExitCode: number}}[];
  ready1: {machineId: string}; ready2: {machineId: string}; descendantStopped: boolean;
  execution: {unauthenticatedStatus: number; accepted: {executionId: string}; view: {outcome: {status: string; content: string}}};
  recovered: {view: {id: string; outcome: {status: string; content: string}}; history: string};
  storage: {rootDenied: boolean; code: string; bytes: number; privateCloud: boolean};
  volume: {id: string; capacityBytes: number}; reattached: {id: string};
  released: {id: string; detached: boolean}; finalRelease: {id: string; detached: boolean}}

export default scenario({id: 'hosted-runtime', version: '1', boundary: 'contract', modelMode: 'none', resources: ['ssh'], timeoutMs: 300000,
  evidenceBytes: 16777216,
  description: 'Qualify a preloaded public machine image in one isolated remote gVisor sandbox and bounded persistent filesystem, retaining History across confirmed stop and release.',
  async run(context) {
    const {image, host, identity, knownHosts} = context.input
    assert.equal(typeof image, 'string'); assert.match(image as string, /^sha256:[a-f0-9]{64}$/)
    assert.equal(typeof host, 'string'); assert.match(host as string, /^root@[a-zA-Z0-9][a-zA-Z0-9.-]{0,252}$/)
    for (const path of [identity, knownHosts]) {assert.equal(typeof path, 'string'); assert.ok((path as string).startsWith('/'))}
    const fixture = await readFile(new URL('../fixtures/hosted-runtime.py', import.meta.url), 'utf8')
    const volume = await readFile(new URL('../../scripts/workspace-volume.py', import.meta.url))
    const config = Buffer.from(JSON.stringify({image, trial: randomUUID()})).toString('base64')
    const program = fixture + '\nprint(json.dumps(witness(json.loads(base64.b64decode(' + JSON.stringify(config) + ')), base64.b64decode(' + JSON.stringify(volume.toString('base64')) + '))))\n'
    const child = spawn('ssh', ['-F', '/dev/null', '-i', identity as string, '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10',
      '-o', 'StrictHostKeyChecking=yes', '-o', 'UserKnownHostsFile=' + knownHosts, host as string, 'python3 -'],
    {stdio: ['pipe', 'pipe', 'pipe'], env: {PATH: process.env.PATH}, signal: context.signal})
    let output = '', diagnostic = ''
    child.stdout.on('data', bytes => {output += bytes; if (output.length > 12582912) child.kill('SIGTERM')})
    child.stderr.on('data', bytes => {diagnostic += bytes; if (diagnostic.length > 1048576) child.kill('SIGTERM')})
    const exit = new Promise<number | null>((resolve, reject) => {child.once('exit', resolve); child.once('error', reject)})
    context.defer('remote-witness', async () => {if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM'); await exit.catch(() => {});
      await context.evidence.text('remote-output', output); await context.evidence.text('remote-diagnostic', diagnostic)})
    child.stdin.end(program)
    assert.equal(await exit, 0, 'Remote witness exited before retaining its result')
    const report = JSON.parse(output) as Report
    await context.evidence.json('hosted', report)
    if (report.recovered?.history) await context.evidence.save('history.bundle', Buffer.from(report.recovered.history, 'base64'), 'application/json')
    else await context.evidence.gap('Full machine History was not retained')
  },
  graders: [{id: 'sandbox-and-retained-machine', version: '2', required: true, async assess(evidence) {
    const r = await evidence.json<Report>('hosted')
    const pass = !r.errors.length && r.containers.length === 2 && r.containers[0]!.id !== r.containers[1]!.id
      && r.containers.every(c => c.image === r.image && c.limits.Runtime === 'runsc' && c.limits.Memory === 536870912 && c.limits.MemorySwap === 536870912
        && c.limits.NanoCpus === 1000000000 && c.limits.PidsLimit === 128 && c.limits.ReadonlyRootfs === true && c.limits.NetworkMode === 'none')
      && r.cleanup.length === 2 && r.cleanup.every(c => !c.state.Running && c.state.Pid === 0 && !c.state.OOMKilled && c.state.ExitCode === 0)
      && JSON.stringify(r.cleanup.map(c => c.id).sort()) === JSON.stringify(r.containers.map(c => c.id).sort())
      && r.ready1.machineId === r.ready2.machineId && r.execution.unauthenticatedStatus === 401
      && r.execution.view.outcome.status === 'completed' && r.execution.view.outcome.content === 'Words: 3'
      && r.recovered.view.outcome.status === 'completed' && r.recovered.view.outcome.content === 'Words: 3'
      && r.recovered.view.id === r.execution.accepted.executionId
      && r.storage.rootDenied && !r.storage.privateCloud && r.storage.code === 'ENOSPC' && r.storage.bytes > 0 && r.storage.bytes < 268435456
      && r.volume.capacityBytes <= 268435456 && r.descendantStopped && r.volume.id === r.reattached.id
      && r.released.detached && r.finalRelease.detached && r.released.id === r.volume.id && r.finalRelease.id === r.volume.id
    return {status: pass ? 'pass' : 'fail', explanation: 'The ordinary machine must complete a finite task and preserve its identity and History across two distinct, stopped runsc containers and a released bounded filesystem. The real filesystem must refuse excess writes; a live descendant must stop. Configured CPU/memory/PID limits are observations, not pressure/load acceptance. Offline networking does not qualify production egress, Fleet integration, edge authorization, backup, browser compatibility or hosted product readiness.', evidence: ['hosted', ...(r.recovered?.history ? ['history.bundle'] : []), 'remote-output', 'remote-diagnostic']}
  }}],
})
