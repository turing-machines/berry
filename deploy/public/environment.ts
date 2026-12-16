import {resolve} from 'node:path'
import {readFileSync} from 'node:fs'

import {RepositoryTransport} from '../../adapters/distribution/transport.ts'
import {parseRepositorySource} from '../../adapters/distribution/feed.ts'

// These addresses appear in Markdown links and copyable shell commands.
function publicOrigin(value: unknown): string {
  if (typeof value !== 'string' || !/^https?:\/\/(?:[a-z0-9.-]+|\[::1\])(?::[1-9]\d*)?$/.test(value))
    throw new Error('Expected a public HTTP(S) origin without a path or credentials')
  const url = new URL(value)
  if (url.origin !== value || url.protocol === 'http:' && !(url.hostname === 'localhost'
    || url.hostname.endsWith('.localhost') || ['127.0.0.1', '[::1]'].includes(url.hostname)))
    throw new Error('Expected HTTPS or an HTTP loopback origin')
  return value
}

export type PublicationOrigins = Readonly<{documentationOrigin: string; repositoryOrigin: string}>

export function publicEnvironment(env = process.env): PublicationOrigins {
  const file = env.BERRY_PUBLIC_ENVIRONMENT === undefined ? new URL('./production.json', import.meta.url) : resolve(env.BERRY_PUBLIC_ENVIRONMENT)
  const record = JSON.parse(readFileSync(file, 'utf8'))
  const origins = {documentationOrigin: publicOrigin(record.documentationOrigin), repositoryOrigin: publicOrigin(record.repositoryOrigin)}
  const urls = Object.values(origins).map(origin => new URL(origin))
  if (Object.keys(record).length !== urls.length || urls.some(url => url.protocol !== 'https:' || !/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(url.hostname))
    || new Set(urls.map(url => url.hostname)).size !== urls.length) throw new Error('Expected distinct public virtual hosts')
  return origins
}

export function publicationOrigins(env: NodeJS.ProcessEnv, localOrigin = 'http://localhost:3000'): PublicationOrigins {
  if (env.BERRY_PUBLIC_ENVIRONMENT !== undefined) {
    const {documentationOrigin, repositoryOrigin} = publicEnvironment(env)
    return {documentationOrigin, repositoryOrigin: new RepositoryTransport(repositoryOrigin).origin}
  }
  const development = env.BERRY_DEVELOPMENT_REPOSITORY
  const repositoryOrigin = development === undefined
    ? new RepositoryTransport(publicEnvironment({}).repositoryOrigin).origin
    : publicOrigin(parseRepositorySource(JSON.parse(development)).origin)
  return {documentationOrigin: publicOrigin(env.BERRY_DOCUMENTATION_ORIGIN ?? localOrigin), repositoryOrigin}
}
