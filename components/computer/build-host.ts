import {createHash} from 'node:crypto'
import {chmod, mkdir, readFile, writeFile, cp, rm} from 'node:fs/promises'
import {existsSync} from 'node:fs'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'

const execute = promisify(execFile)
// Shipped helper runtimes avoid executing an unreviewed node shim during a scan.
// The exact downloaded archive is checked against Node's published manifest;
// desktop's existing file manifest pins the extracted delivery bytes.
export async function buildHostRuntime(platform: 'win32' | 'linux', arch: 'x64' | 'arm64', target: string, cache: string): Promise<void> {
  const version = '24.21.0', name = `node-v${version}-${platform === 'win32' ? 'win' : platform}-${arch}`
  const archive = name + (platform === 'win32' ? '.zip' : '.tar.gz')
  await mkdir(cache, {recursive: true})
  const fetchBytes = async (file: string) => {
    const response = await fetch(`https://nodejs.org/dist/v${version}/${file}`, {signal: AbortSignal.timeout(120000)})
    if (!response.ok) throw new Error('Host Node download failed: ' + response.status)
    return Buffer.from(await response.arrayBuffer())
  }
  const sums = (await fetchBytes('SHASUMS256.txt')).toString('utf8')
  const expected = sums.split('\n').find(line => line.trim().endsWith('  ' + archive))?.split(' ')[0]
  if (!expected) throw new Error('Host Node checksum is unavailable')
  const download = join(cache, archive)
  if (!existsSync(download)) await writeFile(download, await fetchBytes(archive))
  if (createHash('sha256').update(await readFile(download)).digest('hex') !== expected) throw new Error('Host Node checksum mismatch')
  const unpacked = join(cache, name)
  if (!existsSync(unpacked)) {
    if (platform === 'win32' && process.platform !== 'win32') await execute('unzip', ['-q', download, '-d', cache], {timeout: 120000})
    else await execute('tar', ['-xf', download, '-C', cache], {timeout: 120000})
  }
  await mkdir(target, {recursive: true})
  const binary = platform === 'win32' ? 'node.exe' : 'bin/node'
  await cp(join(unpacked, binary), join(target, platform === 'win32' ? 'node.exe' : 'node'))
  await chmod(join(target, platform === 'win32' ? 'node.exe' : 'node'), 0o755)
  await cp(join(unpacked, 'LICENSE'), join(target, 'LICENSE'))
  await writeFile(join(target, 'runtime.json'), JSON.stringify({platform, arch, version, archive, sha256: expected}) + '\n')
  await rm(unpacked, {recursive: true, force: true})
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [platform = 'linux', arch = process.arch] = process.argv.slice(2)
  if (!['linux', 'win32'].includes(platform) || !['x64', 'arm64'].includes(arch)) throw new Error('Unsupported host helper runtime')
  await buildHostRuntime(platform as 'linux' | 'win32', arch as 'x64' | 'arm64',
    fileURLToPath(new URL(`./runtime/${platform}-${arch}/`, import.meta.url)), resolve('clients/desktop/.downloads'))
}
