import {open, readFile, unlink} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {randomUUID} from 'node:crypto'
import {digest} from './evidence.ts'

// An explicit host resource, such as one desktop, can have only one evaluator.
// Never guess that a stale-looking lease is safe to steal from another session.
export async function lease(resource: string, directory: string): Promise<() => Promise<void>> {
  if (!resource.trim() || resource.length > 256) throw new Error('Invalid evaluation resource')
  const path = join(tmpdir(), 'berry-eval-lease-' + digest(resource) + '.json')
  let file
  try { file = await open(path, 'wx', 0o600) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    throw new Error(`Evaluation resource is reserved: ${resource}; inspect ${path} before removing a stale lease`)
  }
  const id = randomUUID()
  try { await file.writeFile(JSON.stringify({id, resource, directory, pid: process.pid, at: new Date().toISOString()})); await file.sync() }
  finally { await file.close() }
  return async () => {
    const current = JSON.parse(await readFile(path, 'utf8'))
    if (current.id !== id) throw new Error('Evaluation lease ownership changed: ' + path)
    await unlink(path)
  }
}
