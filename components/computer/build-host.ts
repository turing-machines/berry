import {chmod, mkdir, mkdtemp, writeFile, cp, rm} from 'node:fs/promises'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {nodeDistribution} from './node-distribution.ts'

const execute = promisify(execFile)
// Shipped helper runtimes avoid executing an unreviewed node shim during a scan.
// The exact downloaded archive is checked against Node's published manifest;
// desktop's existing file manifest pins the extracted delivery bytes.
export async function buildHostRuntime(platform: 'win32' | 'linux', arch: 'x64' | 'arm64', target: string, cache: string): Promise<void> {
  const {version, name, archive, download, sha256} = await nodeDistribution(platform, arch, cache)
  const temporary = await mkdtemp(join(cache, 'peer-node-')), unpacked = join(temporary, name)
  try {
    if (platform === 'win32' && process.platform !== 'win32') await execute('unzip', ['-q', download, `${name}/node.exe`, `${name}/LICENSE`, '-d', temporary], {timeout: 120000})
    else await execute('tar', ['-xf', download, '-C', temporary, `${name}/${platform === 'win32' ? 'node.exe' : 'bin/node'}`, `${name}/LICENSE`], {timeout: 120000})
    await mkdir(target, {recursive: true})
    const binary = platform === 'win32' ? 'node.exe' : 'bin/node'
    await cp(join(unpacked, binary), join(target, platform === 'win32' ? 'node.exe' : 'node'))
    await chmod(join(target, platform === 'win32' ? 'node.exe' : 'node'), 0o755)
    await cp(join(unpacked, 'LICENSE'), join(target, 'LICENSE'))
    await writeFile(join(target, 'runtime.json'), JSON.stringify({platform, arch, version, archive, sha256}) + '\n')
  } finally {await rm(temporary, {recursive: true, force: true})}
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [platform = 'linux', arch = process.arch] = process.argv.slice(2)
  if (!['linux', 'win32'].includes(platform) || !['x64', 'arm64'].includes(arch)) throw new Error('Unsupported host helper runtime')
  await buildHostRuntime(platform as 'linux' | 'win32', arch as 'x64' | 'arm64',
    fileURLToPath(new URL(`./runtime/${platform}-${arch}/`, import.meta.url)), resolve('clients/desktop/.downloads'))
}
