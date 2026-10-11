import {guardWorkload} from './workload.ts'
import {retainUICatalogs} from './ui-catalogs.ts'
import { createHash } from 'node:crypto'
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import {buildWindowsAudio} from '../components/audio/build.ts'
import {buildWindowsWebRTC} from '../components/webrtc/build.ts'
import {stageSourceNative} from '../components/webrtc/native-build/install.ts'
import {buildHostRuntime} from '../components/computer/build-host.ts'
import {buildBridgeCorrections} from '../components/acp/bridges/release.ts'
import {inspectDesktop} from './desktop-deploy.ts'

await guardWorkload()

const [platform = process.platform, arch = process.arch] = process.argv.slice(2)
if (!['win32', 'darwin', 'linux'].includes(platform) || !['x64', 'arm64'].includes(arch)) throw new Error('Unsupported desktop target')
const version = '24.21.0'
const name = `node-v${version}-${platform === 'win32' ? 'win' : platform}-${arch}`
const archive = name + (platform === 'win32' ? '.zip' : '.tar.gz')
const downloads = resolve('clients/desktop/.downloads'), stage = resolve('clients/desktop/runtime')
mkdirSync(downloads, { recursive: true })
async function fetchBytes(name: string) {
  const response = await fetch(`https://nodejs.org/dist/v${version}/${name}`, { signal: AbortSignal.timeout(120000) })
  if (!response.ok) throw new Error(`Node distribution download failed (${response.status})`)
  return Buffer.from(await response.arrayBuffer())
}
const sums = (await fetchBytes('SHASUMS256.txt')).toString('utf8')
const expected = sums.split('\n').find(line => line.trim().endsWith(`  ${archive}`))?.split(' ')[0]
if (!expected) throw new Error('Node distribution checksum was not published')
const download = join(downloads, archive)
if (!existsSync(download)) writeFileSync(download, await fetchBytes(archive))
if (createHash('sha256').update(readFileSync(download)).digest('hex') !== expected) throw new Error('Node distribution checksum mismatch')
function run(command: string, args: string[], cwd?: string) {
  const result = spawnSync(command, args, { ...(cwd ? { cwd } : {}), stdio: 'inherit', timeout: 180000 })
  if (result.status !== 0) throw new Error(`Desktop runtime command failed: ${command}`)
}
// This staging directory is generated distribution content, never runtime state.
rmSync(stage, { recursive: true, force: true })
mkdirSync(stage, { recursive: true })
if (platform === 'win32' && process.platform !== 'win32') run('unzip', ['-q', download, '-d', stage])
else run('tar', ['-xf', download, '-C', stage])
cpSync(join(stage, name), join(stage, 'node'), { recursive: true })
if (platform === 'win32' && process.platform !== 'win32') chmodSync(join(stage, 'node/node.exe'), 0o755)
rmSync(join(stage, name), { recursive: true })
const host = join(stage, 'host')
mkdirSync(host)
const historicalBuilder = resolve('bundles/agent-builder-old')
for (const path of ['machine', 'server', 'adapters', 'components', 'native', 'utils', 'bundles', 'composition', 'assemblies', 'package.json', 'package-lock.json']) {
  cpSync(resolve(path), join(host, path), { recursive: true, filter: path => path !== historicalBuilder && !path.endsWith('.test.ts')
    && path.split(/[\\/]/).at(-1) !== 'node_modules' && path !== resolve('components/computer/runtime') })
}
if (process.env.BERRY_UI_CATALOG_SOURCE) retainUICatalogs(resolve(process.env.BERRY_UI_CATALOG_SOURCE),join(host,'adapters/json-render/dist'))
if (platform === 'win32') {
  const installed = process.platform === 'win32' ? 'C:/Berry' : '/mnt/c/Berry'
  const previous = process.env.BERRY_DESKTOP_NATIVE_SOURCE
    ?? (existsSync(join(installed, '.berry-desktop-files.json')) ? installed : undefined)
  let retained: string | undefined
  if (previous) {
    const identity = inspectDesktop(resolve(previous))
    const audio = join(resolve(previous), 'resources/runtime/host/components/audio')
    if (readFileSync(join(audio, 'wasapi.cs')).equals(readFileSync('components/audio/wasapi.cs'))) retained = audio
    else if (process.env.BERRY_DESKTOP_NATIVE_SOURCE) throw new Error('Explicit native source does not match Windows audio build inputs')
    if (retained) console.log('Retaining unchanged Windows audio from ' + identity)
  }
  buildWindowsAudio(join(host, 'components/audio/wasapi.exe'), retained)
}
const npm = process.env.npm_execpath
// The immutable public client archive is part of the pinned npm closure.
mkdirSync(join(host, 'vendor'), {recursive: true})
cpSync(resolve('vendor/berry-cloud-client-0.1.0.tgz'), join(host, 'vendor/berry-cloud-client-0.1.0.tgz'))
if (!npm) throw new Error('Build the runtime through npm run desktop:runtime')
run(process.execPath, [npm, 'ci', '--omit=dev', '--ignore-scripts', '--no-bin-links', '--no-audit', '--no-fund', `--os=${platform}`, `--cpu=${arch}`], host)
// Protocol adapters are a reviewed build dependency. Discovery and ordinary
// turns never install software or execute a package-manager fallback.
run(process.execPath, [npm, 'ci', '--omit=dev', '--omit=optional', '--ignore-scripts', '--no-bin-links', '--no-audit', '--no-fund'], join(host, 'components/acp/bridges'))
buildBridgeCorrections(join(host, 'components/acp/bridges'))
if (platform === 'win32' || platform === 'linux') {
  const peer = platform === 'win32' ? 'linux' : 'win32'
  await buildHostRuntime(peer, arch as 'x64' | 'arm64', join(host, `components/computer/runtime/${peer}-${arch}`), downloads)
}
if (['linux-x64', 'linux-arm64', 'win32-x64', 'darwin-x64', 'darwin-arm64'].includes(`${platform}-${arch}`)
  && !existsSync(join(host, `node_modules/@roamhq/wrtc-${platform}-${arch}`))) throw new Error('The target WebRTC prebuild is missing')
const sourceNativeArchive = process.env.BERRY_WEBRTC_NATIVE_ARCHIVE
if (sourceNativeArchive) stageSourceNative(host, platform, arch, resolve(sourceNativeArchive))
else if (platform === 'win32' && arch === 'x64') buildWindowsWebRTC(join(host, 'node_modules/@roamhq/wrtc-win32-x64/wrtc.node'))
// PTY is a native host facility. Windows/macOS ship pinned N-API prebuilds;
// Linux builds this one reviewed dependency for its actual target ABI.
if (platform === 'linux') {
  if (process.platform !== platform || process.arch !== arch) throw new Error('Linux PTY requires a native target build')
  run(process.execPath, [npm, 'rebuild', 'node-pty', '--foreground-scripts'], host)
} else if (!existsSync(join(host, 'node_modules/node-pty/prebuilds', `${platform}-${arch}`))) throw new Error('The target PTY prebuild is missing')
writeFileSync(join(stage, 'target.json'), JSON.stringify({ platform, arch, node: version, sha256: expected }) + '\n')
console.log(`Prepared native ${platform}/${arch} backend with verified Node ${version}`)
