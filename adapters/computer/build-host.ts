import {chmod, mkdir, mkdtemp, writeFile, cp, rm} from 'node:fs/promises'
import {join} from 'node:path'
import {nodeDistribution, extractNodeDistribution} from './node-distribution.ts'

// The helper uses Node's verified archive so discovery can run without invoking a local node shim.
export async function buildHostRuntime(platform: 'win32' | 'linux', arch: 'x64' | 'arm64', target: string, cache: string, signal?: AbortSignal): Promise<void> {
  const distribution = await nodeDistribution(platform, arch, cache, signal)
  const {version, name, archive, sha256} = distribution
  const temporary = await mkdtemp(join(cache, 'peer-node-')), unpacked = join(temporary, name)
  try {
    await extractNodeDistribution(distribution, temporary, [platform === 'win32' ? 'node.exe' : 'bin/node', 'LICENSE'], signal)
    await mkdir(target, {recursive: true})
    const binary = platform === 'win32' ? 'node.exe' : 'bin/node'
    await cp(join(unpacked, binary), join(target, platform === 'win32' ? 'node.exe' : 'node'))
    await chmod(join(target, platform === 'win32' ? 'node.exe' : 'node'), 0o755)
    await cp(join(unpacked, 'LICENSE'), join(target, 'LICENSE'))
    await writeFile(join(target, 'runtime.json'), JSON.stringify({platform, arch, version, archive, sha256}) + '\n')
  } finally {await rm(temporary, {recursive: true, force: true})}
}
