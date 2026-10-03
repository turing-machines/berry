import {lstat, mkdir, realpath, rm, writeFile} from 'node:fs/promises'
import {isAbsolute, join, relative, sep} from 'node:path'
import {History} from '../machine/history/history.ts'
import {Memory, reference, isReference} from '../machine/memory/memory.ts'
import {exportBundle, importBundle} from '../machine/memory/bundle.ts'
import {FileStore} from '../adapters/stores/file.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {readDirectory, type DirectoryAllowance} from '../adapters/workspace/directory.ts'
import {hasKeys, isObject} from '../utils/object.ts'

// Host-only allowances do not broaden the directory Tools or installation
// grants. The graph, directory and history formats each retain their owner.
export const checkpointLimits = Object.freeze({bytes: 512 * 1024 * 1024, values: 1_000_000})
const workspaceAllowance: DirectoryAllowance = Object.freeze({entries: 100_000, depth: 64,
  bytes: 256 * 1024 * 1024, fileBytes: 16 * 1024 * 1024, bundle: checkpointLimits})

export async function captureCheckpoint(state: string, directory: string, signal: AbortSignal): Promise<Uint8Array> {
  signal.throwIfAborted()
  if (!(await lstat(state)).isFile() || (await lstat(directory)).isSymbolicLink()) throw new Error('Checkpoint requires an existing history file and a regular workspace directory')
  const source = await realpath(state), workspace = new Workspace(directory)
  const rel = relative(workspace.root, source)
  if (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)) throw new Error('Checkpoint storage must be outside the workspace')
  // SQLite's existing exclusive owner lock rejects a running machine. Every
  // other workspace writer must also be stopped by the operator before capture.
  const history = await History.open(new FileStore(source), () => { throw new Error('Checkpoint requires initialized history') })
  try {
    const archived = importBundle(await history.export(undefined, checkpointLimits), checkpointLimits)
    const files = importBundle(await workspace.capture('.', signal, workspaceAllowance), checkpointLimits)
    const memory = new Memory()
    for (const content of [archived, files]) memory.prepare(Array.from(content.memory.closure(content.root), ref => content.memory.get(ref))).publish()
    const root = memory.put({type: 'machine-checkpoint', version: 1, history: reference(archived.root), workspace: reference(files.root)})
    signal.throwIfAborted()
    return exportBundle(memory, root, checkpointLimits)
  } finally { await workspace.close(); await history.close() }
}

export async function restoreCheckpoint(bytes: Uint8Array, directory: string, signal: AbortSignal) {
  signal.throwIfAborted()
  const {memory, root} = importBundle(bytes, checkpointLimits), value = memory.get(root)
  if (!isObject(value) || !hasKeys(value, ['type', 'version', 'history', 'workspace']) || value.type !== 'machine-checkpoint' || value.version !== 1
    || !isReference(value.history!) || !isReference(value.workspace!)) throw new Error('Expected a machine checkpoint')
  const journal = exportBundle(memory, value.history.$ref, checkpointLimits)
  const files = exportBundle(memory, value.workspace.$ref, checkpointLimits)
  readDirectory(files, workspaceAllowance)
  const candidate = await History.open(new MemoryStore(), () => {throw new Error('Checkpoint has no history')}, {bundle: journal, bundleLimits: checkpointLimits})
  const identity = {machineId: candidate.machineId, generation: candidate.generation, revision: candidate.revision}
  await candidate.close()
  signal.throwIfAborted()
  // Reserve an absent destination exclusively, after both closures validate.
  // A crash can leave an incomplete directory; it has no completion receipt.
  await mkdir(directory, {mode: 0o700})
  const workspace = new Workspace(directory)
  try {
    await workspace.restore('workspace', files, signal, workspaceAllowance)
    signal.throwIfAborted()
    const history = await History.open(new FileStore(join(directory, 'machine.sqlite')), () => {throw new Error('Checkpoint has no history')}, {bundle: journal, bundleLimits: checkpointLimits})
    await history.close()
    const receipt = {root, ...identity, history: 'machine.sqlite', workspace: 'workspace'}
    await writeFile(join(directory, 'checkpoint.json'), JSON.stringify(receipt) + '\n', {flag: 'wx', mode: 0o600, flush: true})
    return receipt
  } catch (error) { await workspace.close(); await rm(directory, {recursive: true, force: true}); throw error }
  finally { await workspace.close() }
}
