import {appendFileSync, existsSync, mkdirSync, readdirSync, statSync, unlinkSync, writeFileSync} from 'node:fs'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {performance} from 'node:perf_hooks'

// Development receipts use the standard Trace Event format. Execution, admission
// and cache validity stay with their existing owners; this observer cannot retry.
export function timingDirectory(environment: NodeJS.ProcessEnv = process.env) {
  return environment.BERRY_DEVELOPMENT_TIME_ROOT ?? join(environment.XDG_STATE_HOME ?? join(homedir(), '.local/state'), 'berry/development-time')
}

export function timingContext(environment: NodeJS.ProcessEnv = process.env) {
  const identifier = (value: string | undefined) => value && /^[a-zA-Z0-9_.:-]{1,128}$/.test(value) ? value : undefined
  const sessionId = identifier(environment.CODEX_THREAD_ID)
  return {sessionId, agent: sessionId ? 'codex' : undefined,
    workloadId: identifier(environment.BERRY_WORKLOAD_ID), workloadSession: identifier(environment.BERRY_WORKLOAD_SESSION),
    parentId: identifier(environment.BERRY_DEVELOPMENT_PARENT_ID)}
}

const journals = new Map<string, {path: string; bytes: number}>()
let warned = false
function record(event: object, environment: NodeJS.ProcessEnv) {
  if (environment.BERRY_DEVELOPMENT_TIME === '0') return
  try {
    const directory = timingDirectory(environment), day = new Date().toISOString().slice(0, 10)
    const key = directory + '/' + day
    let journal = journals.get(key)
    if (!journal) {
      mkdirSync(directory, {recursive: true, mode: 0o700})
      // At most one bounded metadata sweep each day, across all worktrees.
      const marker = join(directory, '.prune-' + day)
      if (!existsSync(marker)) {
        try {
          writeFileSync(marker, '', {flag: 'wx', mode: 0o600})
          for (const name of readdirSync(directory)) if (/^(?:\.prune-)?\d{4}-\d{2}-\d{2}/.test(name)
            && name.replace(/^\.prune-/, '').slice(0, 10) < new Date(Date.now() - 14 * 86400000).toISOString().slice(0, 10)) {
            const path = join(directory, name)
            if (statSync(path).isFile()) unlinkSync(path)
          }
        } catch (error) {if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error}
      }
      journal = {path: join(directory, day + '-' + process.pid + '-' + randomUUID() + '.jsonl'), bytes: 0}
      journals.set(key, journal)
    }
    const line = JSON.stringify(event) + '\n'
    if (journal.bytes + Buffer.byteLength(line) > 1024 * 1024) throw new Error('Per-process timing journal limit reached')
    appendFileSync(journal.path, line, {mode: 0o600})
    journal.bytes += Buffer.byteLength(line)
  } catch {
    if (!warned) {warned = true; process.stderr.write('Development timing capture unavailable; work continues without that receipt.\n')}
  }
}

export type TimingDetails = {cached?: boolean; input?: string; output?: string; selectedTests?: number}
export function beginTiming(category: 'build' | 'check' | 'test' | 'qualification', name: string,
  environment: NodeJS.ProcessEnv = process.env) {
  if (!/^[a-zA-Z0-9_.:-]{1,100}$/.test(name)) throw new Error('Invalid development timing name')
  const id = randomUUID(), start = performance.now(), ts = Date.now() * 1000
  const base = {name, cat: category, id, pid: process.pid, tid: 0,
    args: {...timingContext(environment), cwd: process.cwd(), clock: 'unix-us'}}
  record({...base, ph: 'b', ts}, environment)
  let finished = false
  return {id, finish(status: 'pass' | 'error', details: TimingDetails = {}) {
    if (finished) return
    finished = true
    record({...base, ph: 'e', ts: Date.now() * 1000,
      args: {...base.args, status, durationMs: performance.now() - start, ...details}}, environment)
  }}
}
