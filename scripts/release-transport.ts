import {createReadStream, createWriteStream, mkdirSync} from 'node:fs'
import {rename, rm} from 'node:fs/promises'
import {publicEnvironment} from '../deploy/public/environment.ts'
import {dirname, join} from 'node:path'
import {createHash, randomUUID} from 'node:crypto'
import {pipeline} from 'node:stream/promises'
import {Writable} from 'node:stream'
import {directoryName} from '../utils/directory-name.ts'
import {openFile} from '../adapters/files/reader.ts'
import {RepositoryTransport} from '../adapters/distribution/transport.ts'
import {repository} from './release-source.ts'
import {Feed, parseRepositorySource, type RepositorySource} from '../adapters/distribution/feed.ts'

export async function releaseApi(path: string, method = 'GET', body?: unknown) {
  const token = process.env.GITEA_TOKEN, origin = process.env.GITHUB_SERVER_URL
  if (!origin || !token || !path.startsWith(`repos/${repository}/`) && path !== `repos/${repository}`)
    throw new Error('Release API requires the Gitea workflow credential and Berry repository endpoint')
  const response = await fetch(new URL('/api/v1/' + path, origin), {method, signal: AbortSignal.timeout(60000), redirect: 'error',
    headers: {Authorization: 'token ' + token, 'Content-Type': 'application/json'}, ...body === undefined ? {} : {body: JSON.stringify(body)}})
  if (!response.ok) {await response.body?.cancel(); throw new Error('Gitea API HTTP ' + response.status)}
  return response.status === 204 ? undefined : await response.json()
}
export async function sha256(file: string) {
  const hash = createHash('sha256')
  for await (const bytes of createReadStream(file)) hash.update(bytes)
  return hash.digest('hex')
}

export async function downloadReleaseArtifact(run: string, name: string, file: string): Promise<string> {
  if (!/^\d+$/.test(run)) throw new Error('Select an exact workflow run ID')
  const token = process.env.GITEA_TOKEN, origin = process.env.GITHUB_SERVER_URL
  if (!token || !origin) throw new Error('Artifact acquisition requires the Gitea origin and workflow read token')
  const result = await releaseApi(`repos/${repository}/actions/runs/${run}/artifacts?name=${encodeURIComponent(name)}`)
  const artifact = result.artifacts?.[0]
  if (result.total_count !== 1 || result.artifacts.length !== 1 || artifact.name !== name || artifact.expired
    || artifact.workflow_run?.id !== Number(run) || !Number.isSafeInteger(artifact.id) || artifact.id < 1
    || !Number.isSafeInteger(artifact.size_in_bytes) || artifact.size_in_bytes < 1 || artifact.size_in_bytes > 8 * 1024 ** 3)
    throw new Error('Select one bounded, unexpired artifact from the qualified run')
  const started = performance.now(), signal = AbortSignal.timeout(10 * 60 * 1000)
  const url = new URL(`/api/v1/repos/${repository}/actions/artifacts/${artifact.id}/zip`, origin)
  let response = await fetch(url, {signal, redirect: 'manual', headers: {Authorization: 'token ' + token}})
  if (response.status === 302) {
    const location = response.headers.get('location')
    await response.body?.cancel()
    if (!location) throw new Error('Gitea omitted the artifact location')
    const target = new URL(location, url)
    if (target.origin !== url.origin && target.protocol !== 'https:') throw new Error('Gitea returned an insecure artifact location')
    response = await fetch(target, {signal, redirect: 'error', headers: target.origin === url.origin ? {Authorization: 'token ' + token} : {}})
  }
  if (!response.ok || !response.body) {await response.body?.cancel(); throw new Error('Gitea artifact HTTP ' + response.status)}
  mkdirSync(dirname(file), {recursive: true})
  const temporary = file + '.' + randomUUID() + '.partial'
  let bytes = 0
  try {
    await pipeline(response.body, async function* (source) {
      for await (const chunk of source) {
        bytes += chunk.length
        if (bytes > artifact.size_in_bytes) throw new Error('Gitea artifact exceeded its recorded size')
        yield chunk
      }
    }, createWriteStream(temporary, {flags: 'wx', mode: 0o600}), {signal})
    if (bytes !== artifact.size_in_bytes) throw new Error('Gitea artifact was truncated')
    await rename(temporary, file)
    // Gitea authenticates the run and envelope. The existing release receipt
    // verifies every archive digest and package tree before publication.
    console.error(JSON.stringify({event: 'ci.artifact.download', run, artifact: artifact.id, bytes, durationMs: Math.round(performance.now() - started)}))
    return file
  } finally {await rm(temporary, {force: true})}
}

// A qualified run's artifact holds exactly these regular files.
export async function releaseArtifacts(run: string, name: string, directory: string, names: readonly string[]) {
  const {ZipArchive} = await import('../adapters/archive/zip.ts')
  const archive = await downloadReleaseArtifact(run, name, directory + '.zip')
  for (const name of names) directoryName(name)
  mkdirSync(directory, {recursive: true})
  const owned = new AsyncDisposableStack(), signal = AbortSignal.timeout(300000)
  try {
    const file = owned.adopt(await openFile(archive, signal), file => file.close())
    const zip = owned.adopt(new ZipArchive({file, signal}), zip => zip.close())
    const entries = await Array.fromAsync(zip.entries())
    if (JSON.stringify(entries.map(entry => entry.name).sort()) !== JSON.stringify([...names].sort()))
      throw new Error('Unexpected release artifact entries')
    for (const entry of entries) {
      if (entry.kind !== 'file' || entry.encrypted || !Number.isSafeInteger(entry.bytes) || entry.bytes! < 0 || entry.bytes! > 4 * 1024 ** 3)
        throw new Error('Invalid release artifact entry')
    }
    for (const entry of entries)
      await zip.read(entry, Writable.toWeb(createWriteStream(join(directory, entry.name))), undefined, signal)
  } finally {await owned.disposeAsync()}
}

// Channels are CI promotion policy. Every reader and publisher uses the same
// network protocol and an explicitly installed repository trust root.
export type ReleaseChannel = 'development' | 'stage'
export function repositorySource(channel: ReleaseChannel): RepositorySource {
  if (channel === 'stage') {
    const root = process.env.BERRY_STAGE_REPOSITORY_ROOT
    if (!root) throw new Error('Configure the stage repository TUF root for this CI job')
    const {repositoryOrigin} = publicEnvironment()
    return parseRepositorySource({origin: repositoryOrigin, root: JSON.parse(root)})
  }
  const descriptor = process.env['BERRY_' + channel.toUpperCase() + '_REPOSITORY']
  if (!descriptor) throw new Error(`Configure the ${channel} repository descriptor for this CI job`)
  return parseRepositorySource(JSON.parse(descriptor))
}

export async function releaseFeed(channel: ReleaseChannel): Promise<Feed> {
  const temporary = process.env.RUNNER_TEMP
  if (!temporary) throw new Error('Release acquisition requires the CI private temporary directory')
  const token = process.env['BERRY_' + channel.toUpperCase() + '_READ_TOKEN']
  return new Feed({...repositorySource(channel), cache: join(temporary, 'repository-metadata'), ...(token ? {token} : {})})
}

export async function releasePublisher(channel: ReleaseChannel): Promise<RepositoryTransport> {
  const token = process.env['BERRY_' + channel.toUpperCase() + '_PUBLISH_TOKEN']
  if (!token) throw new Error(`Configure the official CI publisher credential for ${channel}`)
  const {origin} = repositorySource(channel)
  return new RepositoryTransport(origin, token)
}
