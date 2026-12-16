import {open, readFile, unlink, mkdir} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir, hostname} from 'node:os'
import {randomUUID} from 'node:crypto'
import {watch, type FSWatcher} from 'node:fs'
import {basename} from 'node:path'
import {digest} from './evidence.ts'

// An explicit shared resource has one owner regardless of workload mode.
// Capacity admission belongs to the workload supervisor; it cannot waive
// device/account/writer exclusion or give an accepted lease to another owner.
// Never guess that a stale-looking lease is safe to steal from another session.
export async function lease(resource: string, directory: string, root = tmpdir(), signal?: AbortSignal): Promise<() => Promise<void>> {
  if (!resource.trim() || resource.length > 256) throw new Error('Invalid evaluation resource')
  const path = join(root, 'berry-eval-lease-' + digest(resource) + '.json')
  await mkdir(root, {recursive: true})
  let file
  for (;;) {
    signal?.throwIfAborted()
    try { file = await open(path, 'wx', 0o600); break }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      if (!signal) throw new Error(`Evaluation resource is reserved: ${resource}; inspect ${path} before removing a stale lease`)
      // Observe release immediately: a suite that reacquires after each source
      // capture must not continually outrun an existing 250 ms polling waiter.
      // Polling remains a fallback for filesystems without reliable watch events.
      await new Promise<void>(done => {
        let watcher: FSWatcher | undefined, timer: ReturnType<typeof setTimeout> | undefined
        const finish = () => {clearTimeout(timer); watcher?.close(); signal.removeEventListener('abort', finish); done()}
        try {watcher = watch(root, (_event, name) => {if (String(name) === basename(path)) finish()}); watcher.on('error', finish)} catch {}
        timer = setTimeout(finish, 250)
        signal.addEventListener('abort', finish, {once: true})
        if (signal.aborted) finish()
      })
    }
  }
  const id = randomUUID()
  try { await file.writeFile(JSON.stringify({id, resource, directory, host: hostname(), platform: process.platform,
    pid: process.pid, at: new Date().toISOString()})); await file.sync() }
  finally { await file.close() }
  return async () => {
    const current = JSON.parse(await readFile(path, 'utf8'))
    if (current.id !== id) throw new Error('Evaluation lease ownership changed: ' + path)
    await unlink(path)
  }
}
