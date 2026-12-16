import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {parse} from 'smol-toml'
import {downloadDistribution, extractArchive} from '../distribution/download.ts'

const lock = parse(readFileSync(new URL('../../mise.lock', import.meta.url), 'utf8')) as unknown as {
  tools: {node: readonly {version: string; [key: string]: unknown}[]}
}
const runtime = lock.tools.node[0]!
export const nodeVersion = runtime.version

const images: Readonly<Record<string, string>> = {
  bookworm: 'fa52d1669505e29b58c042875b1d65c229e0787a3610fd52869b22b68e480853',
  'bookworm-slim': 'bc0a2afd3b74ce12222fc8bab99271e66257f021078f5f4a5d687a77d280c1d9',
}

export function nodeImage(variant: string): string {
  const digest = images[variant]
  if (!digest) throw new Error('Unsupported Node image variant: ' + variant)
  return `node:${nodeVersion}-${variant}@sha256:${digest}`
}

// Development, CI and packaged runtimes consume the same locked vendor bytes.
// The pinned archive identity of one target, known without acquiring it.
export async function nodeTarget(platform: string, arch: string) {
  if (!['win32', 'linux', 'darwin'].includes(platform) || !['x64', 'arm64'].includes(arch)) throw new Error('Unsupported Node target')
  const name = `node-v${nodeVersion}-${platform === 'win32' ? 'win' : platform}-${arch}`
  const archive = name + (platform === 'win32' ? '.zip' : '.tar.gz')
  const target = runtime[`platforms.${platform === 'win32' ? 'windows' : platform === 'darwin' ? 'macos' : platform}-${arch}`] as {url: string; checksum: string} | undefined
  const expected = target?.checksum.replace(/^sha256:/, '')
  if (!expected || !/^[a-f0-9]{64}$/.test(expected) || target?.url !== `https://nodejs.org/dist/v${nodeVersion}/${archive}`)
    throw new Error('Node archive is not pinned: ' + archive)
  return {name, archive, sha256: expected, version: nodeVersion}
}

export async function nodeDistribution(platform: string, arch: string, cache: string, signal?: AbortSignal) {
  const target = await nodeTarget(platform, arch), download = join(cache, target.archive)
  await downloadDistribution(`https://nodejs.org/dist/v${nodeVersion}/${target.archive}`, target.sha256, download, signal ? {signal} : {})
  return {...target, download}
}

export async function extractNodeDistribution(distribution: Awaited<ReturnType<typeof nodeDistribution>>, target: string, entries: readonly string[] = [], signal?: AbortSignal) {
  const {name, download} = distribution
  const timeout = AbortSignal.timeout(120000)
  await extractArchive(download, target, signal ? AbortSignal.any([signal, timeout]) : timeout, entries.map(entry => `${name}/${entry}`))
}
