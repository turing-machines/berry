import {createHash, randomUUID} from 'node:crypto'
import {homedir} from 'node:os'
import {mkdir, rm, lstat} from 'node:fs/promises'
import {basename, dirname, isAbsolute, join} from 'node:path'
import {externalStoragePath, physicalPath} from '../adapters/files/physical-path.ts'
import {Workspace, WorkspaceBoundary, type SessionWorkspace} from '../adapters/workspace/workspace.ts'
import {WorkspaceRecording} from '../adapters/workspace/recording.ts'
import {fileTransfers} from '../adapters/workspace/retained-files.ts'
import type {Recorder} from '../runtime/history/recording.ts'
import type {Value} from '../runtime/memory/value.ts'
import type {Logger} from '../utils/log.ts'
import {isObject} from '../utils/object.ts'
import {packageLimits} from './package-limits.ts'

export async function localWorkspace(directory: string, selected?: string) {
  const path = selected ?? join(directory, 'workspace')
  externalStoragePath(path, directory)
  if (selected === undefined) await mkdir(path, {recursive: true, mode: 0o700})
  return new Workspace(path)
}

export function localProjects(base: Workspace, state: string, store: string, fixed: boolean) {
  const projects = new Map<string, Workspace>()
  const area = join(physicalPath(state), 'branches')
  const prefix = (id: string) => createHash('sha256').update(id).digest('hex') + '-'
  let owner: Workspace | undefined
  function select(path: string, version?: string) {
    if (!isAbsolute(path)) throw new WorkspaceBoundary('Expected an absolute project directory')
    // Private checkouts are selected only from a committed pin. An explicit
    // project path from a client never opens a directory in runtime storage.
    const checkout = version !== undefined && dirname(path) === area
    if (!checkout && (fixed || path === base.root || path === homedir() || path === dirname(path))) {
      if (version && (path !== base.root || version !== base.version)) throw new WorkspaceBoundary('Project is outside the configured workspace')
      return base
    }
    if (version && projects.get(path)?.version === version) return projects.get(path)!
    const workspace = new Workspace(path)
    externalStoragePath(workspace.root, state)
    if (checkout) {
      if (workspace.root !== path) throw new WorkspaceBoundary('Branch directory has changed')
    } else externalStoragePath(state, workspace.root)
    externalStoragePath(workspace.root, store)
    if (version && workspace.version !== version) throw new WorkspaceBoundary('Project directory has changed')
    const current = projects.get(workspace.root)
    if (current?.version === workspace.version) return current
    projects.set(workspace.root, workspace)
    return workspace
  }
  function pinned(pin: Value) {
    if (!isObject(pin) || typeof pin.root !== 'string' || typeof pin.version !== 'string' || !pin.version)
      throw new WorkspaceBoundary('Invalid project pin')
    return select(pin.root, pin.version)
  }
  function recorder(facilities: ReadonlySet<string>, sandboxed: boolean): Recorder {
    const workspace = (body: Value) => isObject(body) ? body.workspace : undefined
    return {
      required(body, bindings) {
        if (workspace(body) !== undefined) return true
        for (const id of bindings) if (facilities.has(id)) return true
        return false
      },
      async start(body, signal) {
        signal.throwIfAborted()
        if (sandboxed) throw new WorkspaceBoundary('Recording requires a workspace that can be mounted independently')
        const pin = workspace(body)
        const project = pin === undefined ? base : pinned(pin)
        externalStoragePath(project.root, state)
        externalStoragePath(project.root, store)
        return new WorkspaceRecording(project)
      },
      async resume(pin, files, signal) {
        return WorkspaceRecording.resume(pinned(pin), files, signal)
      },
      async fork(id, files, signal) {
        if (sandboxed) throw new WorkspaceBoundary('Cannot mount another workspace in this sandbox')
        if (!owner) {
          await mkdir(area, {recursive: true, mode: 0o700})
          if (physicalPath(area) !== area) throw new WorkspaceBoundary('Branch storage has changed')
          owner ??= new Workspace(area)
        }
        const name = prefix(id) + randomUUID()
        const entries = await WorkspaceRecording.fork(owner, name, files, signal)
        const project = new Workspace(join(area, name))
        projects.set(project.root, project)
        return new WorkspaceRecording(project, entries)
      },
      async discard(id, pin) {
        if (!isObject(pin) || typeof pin.root !== 'string' || dirname(pin.root) !== area || !basename(pin.root).startsWith(prefix(id)))
          throw new WorkspaceBoundary('Workspace does not belong to this session')
        if (!await lstat(pin.root, {throwIfNoEntry: false})) return
        const project = pinned(pin)
        await project.close()
        projects.delete(project.root)
        await project.directory('.')
        await rm(project.root, {recursive: true, force: true})
      },
    }
  }
  return {select, recorder, close: () => Promise.all([owner?.close(), ...[...projects.values()].map(project => project.close())])}
}

export function workspaceTools(workspace: Workspace, log?: Logger, select?: SessionWorkspace) {
  return [...fileTransfers(workspace, packageLimits, log, select)]
}
