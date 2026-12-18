import type {ProjectRuntime} from '../host/project-runtime.ts'
import type {Connection} from '../sdk/client/connection.ts'
import {LocalEndpoint} from './local-endpoint.ts'
import {defaultPackage, packageRoot} from './installation.ts'
import {stat} from 'node:fs/promises'
import {resolve} from 'node:path'
import {isPackageName, manifestFilename, readPackageManifest, type PackageManifest} from '../host/package-manifest.ts'
import {UsageError} from './arguments.ts'
import {Berry} from '../sdk/client/api.ts'
import {sessionInactive} from '../sdk/client/session-control.ts'
import {directManagement} from '../sdk/client/management.ts'
import {problemOf} from '../adapters/http/problem.ts'
import {isModelKind, type ModelKind} from '../runtime/models/kind.ts'
import {isObject} from '../utils/object.ts'
import type {ModelChoice, ModelConfig, ModelOption, ModelSettings} from '../server/model-settings.ts'
import {type DeploymentPage, type DeploymentRecord, type PackageDetails} from '../server/routes.ts'

const bundledSource = resolve(packageRoot, defaultPackage)

type Location = {kind: 'local'; store?: string} | {kind: 'direct'; url: string}

function modelRows(value: unknown): readonly ModelOption[] {
  if (!Array.isArray(value)) throw new Error('Invalid model catalog from the selected runtime')
  return value.map(row => {
    if (!isObject(row) || !isModelKind(row.kind) || typeof row.model !== 'string' || typeof row.provider !== 'string' || typeof row.selected !== 'boolean') {
      throw new Error('Invalid model offer from the selected runtime')
    }
    return {kind: row.kind, model: row.model, provider: row.provider, selected: row.selected, ...(row.unavailable === true && {unavailable: true as const}), ...(isObject(row.config) && {config: row.config as ModelConfig})}
  })
}

export class RuntimeTarget {
  readonly location: Location
  private constructor(location: Location) {this.location = location}
  static local(store?: string) {return new RuntimeTarget({kind: 'local', ...(store && {store})})}
  static direct(url: string) {return new RuntimeTarget({kind: 'direct', url})}

  static fromProject(project: ProjectRuntime, store?: string) {
    const destination = project.destination
    return destination === 'local' ? this.local(store) : this.direct(destination.url)
  }

  async connection(signal: AbortSignal): Promise<Connection> {
    signal.throwIfAborted()
    const target = this.location
    if (target.kind === 'local') {
      const {url, token} = await LocalEndpoint.read()
      return {url, token}
    }
    const token = process.env.BERRY_SERVER_TOKEN
    if (!token) throw new Error('Set BERRY_SERVER_TOKEN for the selected runtime URL.')
    return {url: target.url, token}
  }

  async management(signal: AbortSignal) {
    const target = this.location
    if (target.kind === 'local') {
      const {url, managementToken} = await LocalEndpoint.read()
      return directManagement(url, managementToken, signal)
    }
    const token = process.env.BERRY_MANAGEMENT_TOKEN
    if (!token) throw new Error('Set BERRY_MANAGEMENT_TOKEN for management of this runtime.')
    return directManagement(target.url, token, signal)
  }

  get managed() {return this.location.kind !== 'direct' || !!process.env.BERRY_MANAGEMENT_TOKEN}

  async #installed(name: string, manage: Awaited<ReturnType<RuntimeTarget['management']>>) {
    try {return await manage('packages.get', name) as PackageDetails}
    catch (error) {
      if (problemOf(error).code === 'absent') return
      throw error
    }
  }

  #defaultAgent?: Promise<string | undefined>
  #bundledClosure: Promise<readonly Readonly<{manifest: PackageManifest; bytes: Uint8Array; sha256: string}>[]> | undefined
  defaultAgent() {
    return this.#defaultAgent ??= this.#bundledName()
  }

  async #bundledName() {
    if (!await stat(resolve(bundledSource, manifestFilename), {throwIfNoEntry: false})) return
    return (await readPackageManifest(bundledSource, {requireName: true})).name
  }

  #packBundled(signal: AbortSignal) {
    if (!this.#bundledClosure) {
      const pending = import('./source.ts').then(({packSourceClosure}) => packSourceClosure(bundledSource, signal))
      this.#bundledClosure = pending.catch(error => {
        if (this.#bundledClosure === pending) this.#bundledClosure = undefined
        throw error
      })
    }
    return this.#bundledClosure
  }

  // Deploy the bundled default agent on first use and on CLI updates without
  // overwriting an explicit operator deployment or rollback.
  async syncDefaultAgent(signal: AbortSignal, installIfMissing = true): Promise<string | undefined> {
    if (this.location.kind !== 'local') return
    const name = await this.defaultAgent()
    if (!name) return
    if (!await LocalEndpoint.current()) {
      if (!installIfMissing) return
      await LocalEndpoint.ensure(signal)
    }
    const manage = await this.management(signal)
    const details = await this.#installed(name, manage)
    if (!details && !installIfMissing) return
    const closure = await this.#packBundled(signal)
    const root = closure.at(-1)
    if (!root) return
    if (details) {
      if (details.activeDigest === root.sha256) return name
      let before: number | undefined
      for (;;) {
        const query = new URLSearchParams({limit: '200', ...(before !== undefined ? {before: String(before)} : {})})
        const page = await manage('packages.history', name, undefined, {query}) as DeploymentPage
        if (page.items.some(item => item.digest === root.sha256)) return name
        if (page.next === null) break
        before = page.next
      }
    }
    return (await this.deployClosure(closure, signal)).name
  }

  async installedEntry(name: string, entry: string | undefined, signal: AbortSignal): Promise<string> {
    if (!isPackageName(name)) throw new UsageError('Invalid installed package name.')
    if (this.location.kind === 'local' && !entry && name === await this.defaultAgent()) {
      await this.syncDefaultAgent(signal, true)
    }
    const details = await this.#installed(name, await this.management(signal))
    if (!details) throw new UsageError(`No package is deployed as ${name}.`)
    if (entry) {
      if (!details.entries || !Object.hasOwn(details.entries, entry)) {
        const names = Object.keys(details.entries ?? {})
        throw new UsageError(names.length ? `Select an entry with --export: ${names.join(', ')}` : `Package ${name} has no entry "${entry}".`)
      }
      return details.entries[entry]!
    }
    if (!details.main) {
      const names = Object.keys(details.entries ?? {})
      throw new UsageError(names.length ? `Select an entry with --export: ${names.join(', ')}` : `Package ${name} has no main entrypoint.`)
    }
    return name
  }

  async deployClosure(closure: readonly Readonly<{manifest: PackageManifest; bytes: Uint8Array; sha256: string}>[], signal: AbortSignal): Promise<DeploymentRecord> {
    const root = closure.at(-1)
    const name = root?.manifest.name
    if (!root || !name || !isPackageName(name)) throw new UsageError('Package berry.json must declare a valid "name" before deploying.')
    if (this.location.kind === 'local') await LocalEndpoint.ensure(signal)
    const manage = await this.management(signal)
    if (this.location.kind === 'local' && (await this.#installed(name, manage))?.activeDigest === root.sha256)
      return await manage('packages.deploy', name, {digest: root.sha256}) as DeploymentRecord
    for (let i = 0; i < closure.length - 1; i++) await manage('packages.putBlob', undefined, closure[i]!.bytes)
    return await manage('packages.deploy', name, root.bytes) as DeploymentRecord
  }

  async sessionView(client: Berry, session: string, surface: string | undefined, signal: AbortSignal): Promise<string | undefined> {
    const target = this.location
    try {
      if (target.kind === 'local') {
        const {url, managementToken} = await LocalEndpoint.read()
        const operator = new Berry({url, token: managementToken})
        try {return await operator.openSessionView(session, surface, signal)}
        finally {operator.dispose()}
      }
      return await client.openSessionView(session, surface, signal)
    } catch (error) {
      if (surface === undefined && problemOf(error).reason === 'SESSION_VIEW_UNAVAILABLE') return
      if (!sessionInactive(error)) throw error
    }
  }

  async setSecret(name: string, value: string | null, signal: AbortSignal) {
    const set = (manage: Awaited<ReturnType<RuntimeTarget['management']>>) => manage('secrets.set', name, {value})
    if (this.location.kind !== 'local') return set(await this.management(signal))
    return LocalEndpoint.withProfile(signal, async access => {
      if (access) return set(directManagement(access.url, access.managementToken, signal))
      const [{OperatorCredentials}, {runtimeModelDestinations}] = await Promise.all([
        import('../host/operator-credentials.ts'), import('../host/local-models.ts'),
      ])
      await new OperatorCredentials().setEnvironment(name, value, signal, runtimeModelDestinations.get(name))
    })
  }

  async modelSettings(signal: AbortSignal, kind?: ModelKind, provider?: string, choice?: ModelChoice): Promise<ModelSettings> {
    const filter = {...(kind && {kind}), ...(provider && {provider})}
    const query = async (manage: Awaited<ReturnType<RuntimeTarget['management']>>) =>
      manage(choice ? 'setDefaultModel' : 'listModels', undefined, {...(choice ?? filter), view: 'settings'})
    const location = this.location
    const value = location.kind === 'local' ? await LocalEndpoint.withProfile(signal, async access => {
      if (access) {
        if (location.store && resolve(location.store) !== access.store) throw new Error('The local runtime is running with a different store')
        return query(directManagement(access.url, access.managementToken, signal))
      }
      const {stoppedModelSettings} = await import('../host/local-runtime.ts')
      return stoppedModelSettings(location.store ?? LocalEndpoint.store, signal, kind, provider, choice)
    }) : await query(await this.management(signal))
    if (!isObject(value) || !Array.isArray(value.kinds) || !value.kinds.every(isModelKind) || !Array.isArray(value.providers)) {
      throw new Error('Invalid model settings from the selected runtime')
    }
    const providers = value.providers.map((row): ModelSettings['providers'][number] => {
      if (!isObject(row) || typeof row.provider !== 'string' || typeof row.connected !== 'boolean') {
        throw new Error('Invalid model source from the selected runtime')
      }
      return {provider: row.provider, connected: row.connected, ...(typeof row.credential === 'string' && {credential: row.credential}), ...(typeof row.reason === 'string' && {reason: row.reason})}
    })
    return {kinds: value.kinds, providers, models: modelRows(value.models)}
  }
}
