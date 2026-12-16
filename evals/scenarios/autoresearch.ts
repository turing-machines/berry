import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {readFile, writeFile} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {launch} from '../../tests/fixtures/cli-runtime.ts'
import {completion, openRouterServer} from '../../tests/fixtures/openrouter-server.ts'
import {scenario} from '../scenario.ts'

const original = 'export function sum(a,b) { const total = a + b; return total }\n'
const winner = 'export const sum=(a,b)=>a+b\n'
type Result = {
  branch: string
  baseline: {commit: string; score: number}
  best: {commit: string; score: number}
  attempts: {status: string; score?: number}[]
}

export default scenario({
  id: 'autoresearch', version: '1', boundary: 'api', modelMode: 'controlled', timeoutMs: 120000, evidenceBytes: 1048576,
  description: 'Keep only a verified improvement on a separate Git branch while preserving staged and unstaged work.',
  async run(context) {
    const {workspace, profile, signal, evidence} = context
    const git = (...args: string[]) => execFileSync('git', args, {cwd: workspace, encoding: 'utf8', timeout: 10000}).trimEnd()
    git('init', '-q', '-b', 'original')
    const target = 'sum.mjs', file = join(workspace, target)
    await writeFile(file, original)
    await writeFile(join(workspace, 'check.mjs'), "import {sum} from './sum.mjs'; if (sum(2,3)!==5 || sum(-2,1)!==-1) process.exit(1)")
    await writeFile(join(workspace, 'measure.mjs'), "import {statSync} from 'node:fs'; console.log('bytes: '+statSync('sum.mjs').size)")
    git('add', target, 'check.mjs', 'measure.mjs')
    git('-c', 'user.name=Eval', '-c', 'user.email=eval@berry.invalid', 'commit', '-qm', 'Baseline')
    const base = git('rev-parse', 'HEAD')
    await writeFile(file, 'Staged user work')
    git('add', target)
    await writeFile(file, 'Unstaged user work')

    const candidates = [winner, 'export const sum=()=>0\n', original]
    const provider = await openRouterServer(profile, (_path, body, response) => {
      const {history, source} = JSON.parse(body.messages.find((item: {role: string}) => item.role === 'user').content)
      const result = {hypothesis: ['Remove temporary', 'Try a constant', 'Restore verbose form'][history.length],
        oldText: source, newText: candidates[history.length]}
      completion(response, body.model, {content: JSON.stringify({result})}, 'stop')
    })
    context.defer('provider', provider.close)
    context.collect('provider', () => evidence.json('provider', provider.failures))
    const host = await launch({signal, after: close => context.defer('runtime', async () => {await close()})},
      profile, resolve('agents/autoresearch/berry.json'), undefined, {BERRY_MODEL_PROVIDER: 'openrouter',
        BERRY_MODEL: 'minimax/minimax-m3', OPENROUTER_API_KEY: 'fixture-key', NODE_OPTIONS: provider.preload}, workspace)
    const input = {goal: 'Minimize the size of the sum function while preserving its result.', target, attempts: candidates.length,
      benchmark: ['node', 'measure.mjs'], check: ['node', 'check.mjs'], metric: 'bytes', direction: 'min'}
    const events = await Array.fromAsync(host.client.startSession({binding: host.entries.main!, input}, signal, {stream: true}))
    await evidence.json('events', events)
    const outcome = events.at(-1)
    assert.ok(outcome?.type === 'outcome' && outcome.value.status === 'completed', JSON.stringify(outcome))
    const run = outcome.value.value as Result
    assert.match(run.branch, /^autoresearch\/[0-9a-f]{64}$/)
    await evidence.json('result', run)
    await evidence.json('repository', {base, head: git('rev-parse', 'HEAD'), staged: git('show', ':' + target),
      file: await readFile(file, 'utf8'), status: git('status', '--porcelain'), best: git('rev-parse', run.branch),
      content: git('show', run.branch + ':' + target), count: Number(git('rev-list', '--count', 'HEAD..' + run.branch))})
  },
  graders: [{id: 'keep-best', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<Result>('result')
    assert.deepEqual(result.attempts.map(item => item.status), ['keep', 'failed', 'discard'])
    assert.equal(result.baseline.score, original.length)
    assert.equal(result.best.score, winner.length)
    assert.equal(result.attempts[2]!.score, original.length)
    assert.deepEqual(await evidence.json('repository'), {
      base: result.baseline.commit, head: result.baseline.commit, staged: 'Staged user work', file: 'Unstaged user work',
      status: 'MM sum.mjs', best: result.best.commit, content: winner.trimEnd(), count: 1,
    })
    return {status: 'pass', explanation: 'Only the smaller correct function was committed. The initial checkout and index are intact.',
      evidence: ['result', 'repository']}
  }}],
})
