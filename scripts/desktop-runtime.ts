import {guardWorkload} from './workload.ts'
import {retainUICatalogs} from './ui-catalogs.ts'
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import {buildWindowsAudio} from '../components/audio/build.ts'
import {buildWindowsWebRTC} from '../components/webrtc/build.ts'
import {macosSourceArchive, stageSourceNative} from '../components/webrtc/native-build/install.ts'
import {buildHostRuntime} from '../components/computer/build-host.ts'
import {stagePty} from '../components/computer/native-build.ts'
import {macNativeToolchain, buildMacProcessObservation, buildMacAudio} from './macos-native.ts'
import {buildBridgeCorrections} from '../components/acp/bridges/release.ts'
import {readDesktopInputs} from './desktop-deploy.ts'
import {nodeDistribution} from '../components/computer/node-distribution.ts'
import {cachedBuild, fingerprint, hash} from './build-cache.ts'

await guardWorkload()

const [platform = process.platform, arch = process.arch] = process.argv.slice(2)
if (!['win32', 'darwin', 'linux'].includes(platform) || !['x64', 'arm64'].includes(arch)) throw new Error('Unsupported desktop target')
if (platform === 'darwin' && (process.platform !== 'darwin' || process.arch !== arch)) throw new Error('macOS runtime preparation requires a native Mac of the target architecture')
const nativeToolchain = platform === 'darwin' ? macNativeToolchain() : ''
const downloads = resolve('clients/desktop/.downloads'), stage = resolve('clients/desktop/runtime')
const installed = process.platform === 'win32' ? 'C:/Berry' : '/mnt/c/Berry'
const previous = process.env.BERRY_DESKTOP_NATIVE_SOURCE
  ?? (existsSync(join(installed, '.berry-desktop-files.json')) ? installed : undefined)
let retained: {source: Uint8Array; executable: Uint8Array} | undefined
if (platform === 'win32' && previous) {
  const prefix = 'resources/runtime/host/components/audio/', names = [prefix + 'wasapi.cs', prefix + 'wasapi.exe']
  const {identity, inputs} = readDesktopInputs(resolve(previous), names)
  if (inputs[names[0]!]!.equals(readFileSync('components/audio/wasapi.cs')))
    retained = {source: inputs[names[0]!]!, executable: inputs[names[1]!]!}
  else if (process.env.BERRY_DESKTOP_NATIVE_SOURCE) throw new Error('Explicit native source does not match Windows audio build inputs')
  if (retained) console.log(JSON.stringify({build: 'retained-audio', identity, filesRead: names.length,
    bytesRead: Object.values(inputs).reduce((n, bytes) => n + bytes.length, 0)}))
}
const roots = ['machine', 'server', 'adapters', 'components', 'native', 'utils', 'bundles', 'composition', 'assemblies', 'examples/machines', 'distribution.yaml', 'package.json', 'package-lock.json']
const sourceNativeArchive = process.env.BERRY_WEBRTC_NATIVE_ARCHIVE ?? (platform === 'darwin' ? macosSourceArchive.path : undefined)
await cachedBuild({name: 'runtime',
  inputs: () => fingerprint(process.cwd(), [...roots, 'scripts/desktop-runtime.ts', 'scripts/desktop-deploy.ts', 'scripts/ui-catalogs.ts', 'scripts/macos-native.ts',
    'vendor/berry-cloud-client-0.1.0.tgz'], path => path.split('/').includes('node_modules') || path.endsWith('.test.ts') || path === 'bundles/agent-builder-old' || path === 'components/computer/runtime' || path === 'components/audio/runtime')
    + fingerprint(process.cwd(), ['adapters/json-render/dist', ...(process.env.BERRY_UI_CATALOG_SOURCE ? [resolve(process.env.BERRY_UI_CATALOG_SOURCE)] : []),
      ...(sourceNativeArchive ? [resolve(sourceNativeArchive)] : [])])
    + JSON.stringify([platform, arch, retained ? hash(retained.executable) : null, nativeToolchain]),
  outputs: () => ['clients/desktop/runtime'],
  async build() {
    const {version, name, download, sha256: expected} = await nodeDistribution(platform, arch, downloads)
    function run(command: string, args: string[], cwd?: string) {
      const result = spawnSync(command, args, { ...(cwd ? { cwd } : {}), stdio: 'inherit', timeout: 180000 })
      if (result.status !== 0) throw new Error(`Desktop runtime command failed: ${command} ${args.join(' ')} (${result.error?.message ?? result.signal ?? result.status})`)
    }
    // This staging directory is generated distribution content, never runtime state.
    rmSync(stage, { recursive: true, force: true })
    mkdirSync(stage, { recursive: true })
    if (platform === 'win32' && process.platform !== 'win32') run('unzip', ['-q', download, '-d', stage])
    else run('tar', ['-xf', download, '-C', stage])
    renameSync(join(stage, name), join(stage, 'node'))
    if (platform === 'win32' && process.platform !== 'win32') chmodSync(join(stage, 'node/node.exe'), 0o755)
    const host = join(stage, 'host')
    mkdirSync(host)
    const historicalBuilder = resolve('bundles/agent-builder-old')
    for (const path of roots) {
      cpSync(resolve(path), join(host, path), { recursive: true, filter: path => path !== historicalBuilder && !path.endsWith('.test.ts')
        && path.split(/[\\/]/).at(-1) !== 'node_modules' && path !== resolve('components/computer/runtime') && path !== resolve('components/audio/runtime') })
    }
    // Distribution sources are compiled for the target at build time. Starting
    // a desktop never recompiles the shipped default packages.
    const {buildAssembly} = await import('../composition/assembly.ts')
    writeFileSync(join(host, 'assemblies/assistant/machine.bundle'),
      await buildAssembly(resolve('assemblies/assistant/machine.yaml'), platform))
    if (process.env.BERRY_UI_CATALOG_SOURCE) await retainUICatalogs(resolve(process.env.BERRY_UI_CATALOG_SOURCE),join(host,'adapters/json-render/dist'))
    if (platform === 'win32') buildWindowsAudio(join(host, 'components/audio/wasapi.exe'), retained)
    if (platform === 'darwin') {
      buildMacAudio(join(host, 'components/audio/runtime/avfoundation'))
      buildMacProcessObservation(join(host, `components/computer/runtime/darwin-${arch}/process-observation`))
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
    // A WSL host loads its worker across the Windows file system, where every
    // module costs a round trip. One bundled module replaces that graph; the
    // native PTY stays external and import.meta.url keeps its directory. The
    // browser a hosted machine's sandbox launches is resolved only there.
    const {build: bundle} = await import('esbuild')
    await bundle({entryPoints: [join(host, 'components/computer/host-worker.ts')], outfile: join(host, 'components/computer/host-worker.mjs'),
      bundle: true, format: 'esm', platform: 'node', target: 'node24', external: ['node-pty', 'playwright-core'], legalComments: 'none', logLevel: 'warning',
      banner: {js: "import {createRequire as berryRequire} from 'node:module'; const require = berryRequire(import.meta.url);"}})
    if (['linux-x64', 'linux-arm64', 'win32-x64', 'darwin-x64', 'darwin-arm64'].includes(`${platform}-${arch}`)
      && !existsSync(join(host, `node_modules/@roamhq/wrtc-${platform}-${arch}`))) throw new Error('The target WebRTC prebuild is missing')
    if (sourceNativeArchive) stageSourceNative(host, platform, arch, resolve(sourceNativeArchive))
    else if (platform === 'win32' && arch === 'x64') buildWindowsWebRTC(join(host, 'node_modules/@roamhq/wrtc-win32-x64/wrtc.node'))
    // PTY is a native host facility. Windows/macOS ship pinned N-API prebuilds;
    // Linux builds this one reviewed dependency for its actual target ABI.
    if (platform === 'linux') {
      if (process.platform !== platform || process.arch !== arch) throw new Error('Linux PTY requires a native target build')
      run(process.execPath, [npm, 'rebuild', 'node-pty', '--foreground-scripts'], host)
    } else stagePty(host, platform, arch)
    writeFileSync(join(stage, 'target.json'), JSON.stringify({ platform, arch, node: version, sha256: expected }) + '\n')
    console.log(`Prepared native ${platform}/${arch} backend with verified Node ${version}`)

  }})
