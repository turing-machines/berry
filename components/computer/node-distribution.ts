import {createHash, randomUUID} from 'node:crypto'
import {mkdir, readFile, writeFile, rename} from 'node:fs/promises'
import {join} from 'node:path'

export const nodeVersion = '24.21.0'

// Reviewed upstream SHASUMS256.txt from https://nodejs.org/dist/v24.21.0/.
// Updating Node requires updating this pinned input, not a network request on
// every local build. Both desktop and peer-host runtimes use the same closure.
export async function nodeDistribution(platform: string, arch: string, cache: string) {
  if (!['win32', 'linux', 'darwin'].includes(platform) || !['x64', 'arm64'].includes(arch)) throw new Error('Unsupported Node target')
  const name = `node-v${nodeVersion}-${platform === 'win32' ? 'win' : platform}-${arch}`
  const archive = name + (platform === 'win32' ? '.zip' : '.tar.gz')
  const sums = await readFile(new URL('./node-checksums.txt', import.meta.url), 'utf8')
  const expected = sums.split('\n').find(line => line.endsWith('  ' + archive))?.split(' ')[0]
  if (!expected || !/^[a-f0-9]{64}$/.test(expected)) throw new Error('Node checksum is not pinned: ' + archive)
  await mkdir(cache, {recursive: true})
  const download = join(cache, archive)
  let bytes = await readFile(download).catch(error => {if (error.code !== 'ENOENT') throw error})
  if (!bytes) {
    const response = await fetch(`https://nodejs.org/dist/v${nodeVersion}/${archive}`, {signal: AbortSignal.timeout(120000)})
    if (!response.ok) throw new Error('Node download failed: ' + response.status)
    bytes = Buffer.from(await response.arrayBuffer())
    if (createHash('sha256').update(bytes).digest('hex') !== expected) throw new Error('Node distribution checksum mismatch')
    const temporary = download + '.' + randomUUID() + '.tmp'
    await writeFile(temporary, bytes)
    await rename(temporary, download)
  } else if (createHash('sha256').update(bytes).digest('hex') !== expected) throw new Error('Node distribution checksum mismatch')
  return {name, archive, download, sha256: expected, version: nodeVersion}
}
