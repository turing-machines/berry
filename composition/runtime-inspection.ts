import {fork} from 'node:child_process'
import {join} from 'node:path'
import {HostStorage, type StorageRequest} from './host-storage.ts'
import type {StorePool} from '../adapters/stores/pool.ts'
import type {RuntimeSource} from './resident-hosts.ts'
import type {RuntimeInspection} from './runtime-compatibility.ts'

export type CandidateInspection = Readonly<{status: 'records-compatible'; inspection: RuntimeInspection}>
  | Readonly<{status: 'refused'; reason: 'candidate_inspection_failed' | 'update_cancelled'}>

// One candidate process borrows one immutable namespace. Its exit and the
// original journal owner's release must both settle before a result is usable.
export async function inspectRuntime(storage: StorePool, path: string, source: RuntimeSource, signal: AbortSignal): Promise<CandidateInspection> {
  if (signal.aborted) return {status: 'refused', reason: 'update_cancelled'}
  const owner = new HostStorage({open: (path, options) => storage.open(path, {...options, readOnly: true})}, selected => selected === path)
  let stdout = '', invalid = false
  const child = fork(join(source.directory, 'composition/runtime-probe.ts'), ['--shared', path, source.identity], {
    execArgv: [], cwd: source.directory, env: {PATH: process.env.PATH, LANG: 'C.UTF-8'}, stdio: ['ignore', 'pipe', 'ignore', 'ipc'],
  })
  let failure: unknown, force: ReturnType<typeof setTimeout> | undefined
  const exited = new Promise<{code: number | null; signal: NodeJS.Signals | null}>(resolve => {
    child.once('error', error => {failure = error})
    child.once('close', (code, signal) => resolve({code, signal}))
  })
  const stop = () => {
    if (child.exitCode !== null || child.signalCode !== null) return
    child.kill('SIGTERM')
    force ??= setTimeout(() => child.kill('SIGKILL'), 5000)
  }
  const timeout = setTimeout(stop, 30000)
  signal.addEventListener('abort', stop, {once: true})
  child.stdout!.on('data', (bytes: Buffer) => {
    if (invalid) return
    if (Buffer.byteLength(stdout) + bytes.length > 8192) {invalid = true; stdout = ''; stop()}
    else stdout += bytes.toString('utf8')
  })
  const receive = (message: StorageRequest) => {
    void owner.receive(message).then(result => {
      if (child.connected) child.send(result, error => {if (error) stop()})
    }).catch(stop)
  }
  child.on('message', receive)
  try {
    const result = await exited
    child.off('message', receive)
    await owner.close()
    if (signal.aborted) return {status: 'refused', reason: 'update_cancelled'}
    if (!failure && !invalid && result.code === 0 && result.signal === null) {
      try {
        const inspection = JSON.parse(stdout) as RuntimeInspection
        if (inspection.contract === 'runtime-inspection-v1' && inspection.candidate === source.identity && inspection.unresolvedCalls === 0)
          return {status: 'records-compatible', inspection}
      } catch { /* Invalid candidate output never becomes compatibility evidence. */ }
    }
    return {status: 'refused', reason: 'candidate_inspection_failed'}
  } finally {
    clearTimeout(timeout); clearTimeout(force); signal.removeEventListener('abort', stop)
    child.off('message', receive)
  }
}
