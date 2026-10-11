import {randomUUID} from 'node:crypto'
import {mkdir, readFile, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {FileStore} from '../adapters/stores/file.ts'
import {History} from '../machine/history/history.ts'
import {State} from '../machine/history/state.ts'
import {isObject} from '../utils/object.ts'

/** Initialize only the caller's dedicated development profile through ordinary State. */
export async function developmentAccount(profile: string, origin: string) {
  const url = new URL(origin)
  if (url.origin !== origin || url.protocol !== 'http:' || url.hostname !== '127.0.0.1') throw new Error('Development account must use explicit IPv4 loopback')
  const directory = join(profile, 'machine')
  await mkdir(directory, {recursive: true})
  const history = await History.open(new FileStore(join(directory, 'machine.sqlite')), randomUUID)
  try {
    const state = new State(history), selected = await state.get('machine.cloud-account', 'configuration')
    if (selected.value !== null) {
      if (!isObject(selected.value) || selected.value.origin !== origin) throw new Error('Retained development profile belongs to another account origin; it was not redirected')
      return
    }
    await state.set('machine.cloud-account', 'configuration', selected.version,
      {id: 'berry-cloud', origin, secret: 'BERRY_CLOUD', namespace: 'machine.cloud-account', predecessor: null})
  } finally {await history.close()}
}

/** A minimal real native composition, with only the selected Cloud connection granted. */
export async function developmentAssembly(directory: string, connection: string) {
  if (!/^berry-cloud-[a-f0-9]{64}$/.test(connection)) throw new Error('Expected the published Cloud connection identity')
  const bundle = join(directory, 'probe')
  await mkdir(bundle, {recursive: true})
  for (const name of ['package.yaml', 'probe.md']) await writeFile(join(bundle, name), await readFile(new URL(`./cloud-probe/${name}`, import.meta.url)))
  const assembly = join(directory, 'assembly.json')
  await writeFile(assembly, JSON.stringify({entry: 'development/cloud-probe', startup: true, models: {preference: [connection]},
    permissions: [connection], packages: {'berry/vault': {version: '1'}, 'development/cloud-probe': {version: '1', source: './probe/package.yaml'}},
    limits: {calls: 20, steps: 100, concurrency: 2, timeout: 300000}}), {mode: 0o600})
  return assembly
}
