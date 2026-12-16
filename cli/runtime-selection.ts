import {isUUID} from '../utils/uuid.ts'
import {hostname} from 'node:os'
import type {Destination, ProjectRuntime} from '../host/project-runtime.ts'
import {runtimeAddress} from '../sdk/client/connection.ts'
import {operatorDirectory} from '../host/operator-directory.ts'
import {Berry} from '../sdk/node/index.ts'
import {LocalEndpoint} from './local-endpoint.ts'
import {RuntimeTarget} from './runtime-target.ts'
import {cliNotice} from './output.ts'
import {UsageError} from './arguments.ts'
import {terminalMenu, type MenuItem, type MenuPage, type MenuScreen} from './terminal-menu.ts'

function localRuntime() {return {kind: 'local', name: hostname()}}

function selectionInfo(destination: Destination) {
  if (destination === 'local') {
    const local = localRuntime()
    return {...local, label: 'Local · ' + local.name, profile: operatorDirectory()}
  }
  return {kind: 'direct', label: destination.url, url: destination.url}
}

export async function describeRuntime(destination: Destination, json = false, signal?: AbortSignal) {
  const info = selectionInfo(destination)
  const id = signal && (await endpoint(destination, signal)).id
  const selected = id ? {...info, id} : info
  if (json) return JSON.stringify(selected)
  return [selected.label, id, process.env.BERRY_CONFIG_DIR && 'profile' in selected && selected.profile].filter(Boolean).join('\n')
}

type RuntimeRow = Readonly<{id?: string; kind: string; name: string; location: string; current: boolean; status: string; reason?: string}>
type Choice = {target: Destination; row: RuntimeRow}
type Directory = {items: Choice[]}

function endpointTargets(current: Destination): Destination[] {
  return current === 'local' ? ['local'] : ['local', current]
}

// Inspect the published endpoint with a bounded, authenticated read. Discovery
// never starts a host, allocates a sandbox or changes the project's destination.
async function endpoint(target: Destination, signal: AbortSignal): Promise<Pick<RuntimeRow, 'id' | 'status' | 'reason'>> {
  try {
    const stop = AbortSignal.any([signal, AbortSignal.timeout(3000)])
    const access = target === 'local' ? await LocalEndpoint.current() : await RuntimeTarget.direct(target.url).connection(stop)
    if (!access) {
      const id = await LocalEndpoint.stoppedId()
      return {status: 'stopped', ...(id && {id})}
    }
    const client = new Berry(access)
    try {
      const {id} = await client.readRuntime(stop)
      if (!isUUID(id)) throw new Error('The endpoint has no valid runtime UUID')
      return {id, status: 'running'}
    } finally {client.dispose()}
  } catch (error) {
    signal.throwIfAborted()
    return {status: 'unavailable', reason: cliNotice(error)}
  }
}

export async function* runtimeDirectory(current: Destination, signal: AbortSignal) {
  const endpoints = endpointTargets(current)
  const rows = endpoints.map((target): Choice => {
    const row = target === 'local' ? {...localRuntime(), location: 'local'}
      : {kind: 'direct', name: target.url, origin: target.url, location: 'remote'}
    return {target, row: {...row, current: target === current, status: 'checking'}}
  })
  const snapshot = (): Directory => {
    const items: Choice[] = [], positions = new Map<string, number>()
    for (const choice of rows) {
      const {id, current} = choice.row
      const position = id === undefined ? undefined : positions.get(id)
      if (position === undefined) {
        if (id !== undefined) positions.set(id, items.length)
        items.push(choice)
      } else if (current) items[position] = choice
    }
    return {items}
  }
  yield snapshot()
  const reads = endpoints.map(async (target, index) => {
    const status = await endpoint(target, signal)
    rows[index] = {target, row: {...rows[index]!.row, ...status}}
  })
  const pending = new Map(reads.map((read, index) => [index, read.then(() => index)]))
  while (pending.size) {
    pending.delete(await Promise.race(pending.values()))
    signal.throwIfAborted()
    if (pending.size) yield snapshot()
  }
  return snapshot()
}

export async function chooseRuntime(project: ProjectRuntime, identifier: string | undefined, canPrompt: boolean, signal: AbortSignal) {
  const save = (value: Destination) => project.select(value, signal)
  if (identifier === 'local') return save('local')
  if (identifier?.includes('://')) return save({url: runtimeAddress(identifier)})
  if (!identifier && !canPrompt) throw new UsageError('Choose a runtime with berry runtime use local, <id> or <url>.')
  if (identifier && (isUUID(identifier) || /^[0-9a-f]{8}$/.test(identifier))) {
    const targets = endpointTargets(project.destination).reverse()
    const ids = new Map<string, Destination>()
    for (const target of targets) {
      const {id} = await endpoint(target, signal)
      if (id === identifier) return save(target)
      if (id?.startsWith(identifier) && !ids.has(id)) ids.set(id, target)
    }
    if (!isUUID(identifier)) {
      if (ids.size > 1) throw new UsageError('Ambiguous runtime ID ' + identifier + '. Use the full UUID from berry runtime list --json.')
      for (const target of ids.values()) return save(target)
    }
  }
  if (identifier) throw new UsageError('Choose local, a runtime ID from berry runtime list or a server URL. Berry Cloud is unavailable (TBA).')
  const directory: MenuPage = loading => {
    const updates = runtimeDirectory(project.destination, loading)
    const screen = ({items: choices}: Directory): MenuScreen => {
      const items: MenuItem[] = choices.map(({target, row}) => ({
        id: target === 'local' ? 'local' : target.url, label: selectionInfo(target).label,
        detail: ' · ' + row.status + (row.reason ? ' · ' + row.reason : ''),
        current: row.current, action: () => save(target),
      }))
      return {title: 'Choose a runtime for this project', items, notice: 'Berry Cloud (TBA)'}
    }
    const next = async (): Promise<MenuScreen> => {
      const {value, done} = await updates.next()
      return done ? screen(value) : {...screen(value), next}
    }
    return next()
  }
  await terminalMenu(directory, signal)
}
