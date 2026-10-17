import {guardWorkload} from './workload.ts'
import { execFileSync, spawnSync } from 'node:child_process'
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {cachedBuild, fingerprint, sourceOnly} from './build-cache.ts'
import {createRequire, stripTypeScriptTypes} from 'node:module'
import {desktopSources} from '../clients/desktop/sources.ts'
import {dirname, relative, resolve} from 'node:path'
import {writeMacPackageReceipt} from './macos-package.ts'
import {assembleDesktop, desktopShellFingerprint} from './desktop-assemble.ts'

await guardWorkload()

const [platform = process.platform, arch = process.arch] = process.argv.slice(2)
const target = { win32: 'win', darwin: 'mac', linux: 'linux' }[platform]
if (!target || !['x64', 'arm64'].includes(arch)) throw new Error('Usage: npm run desktop:build -- <win32|darwin|linux> <x64|arm64>')
if (platform === 'darwin' && (process.platform !== 'darwin' || process.arch !== arch))
  throw new Error('Build macOS on a native Mac of the target architecture so signing and native dependencies can be verified')
const directory = `clients/desktop/release/${target}${arch === 'x64' ? '' : '-' + arch}${platform === 'darwin' ? '' : '-unpacked'}`
const npm = process.env.npm_execpath
if (!npm) throw new Error('Use npm run desktop:build')
function run(args: string[]) {
  const result = spawnSync(process.execPath, args, { stdio: 'inherit', timeout: 600000,
    env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: 'false' } })
  if (result.status !== 0) throw new Error(`Desktop build failed (${result.status})`)
}
run([npm, 'run', 'client:build'])
run([npm, 'run', 'desktop:runtime', '--', platform, arch])
const application = `win${arch === 'x64' ? '' : '-' + arch}-unpacked`
const shell = `.build-cache/desktop-shell-${platform}-${arch}`
const shellInputs = () => desktopShellFingerprint(process.cwd()) + fingerprint(process.cwd(), ['scripts/desktop-assemble.ts'])
function generate() {
  mkdirSync('clients/desktop/generated', {recursive: true})
  // Each Cloud client module a shell source imports ships beside it; the
  // client's public modules are self-contained ESM.
  const cloudModules = new Set<string>()
  for (const [name, source] of Object.entries(desktopSources)) {
    let code = stripTypeScriptTypes(readFileSync(source, 'utf8'))
      .replace(/'@berry\/cloud-client\/([a-z]+)'/g, (_, module: string) => {cloudModules.add(module); return `'./cloud-${module}.mjs'`})
    for (const [dependency, path] of Object.entries(desktopSources)) {
      let specifier = relative(dirname(source), path).replaceAll('\\', '/')
      if (!specifier.startsWith('.')) specifier = './' + specifier
      code = code.replaceAll(`'${specifier}'`, `'./${dependency}'`)
    }
    writeFileSync(`clients/desktop/generated/${name}`, code)
  }
  for (const module of cloudModules)
    writeFileSync(`clients/desktop/generated/cloud-${module}.mjs`, readFileSync(createRequire(import.meta.url).resolve('@berry/cloud-client/' + module), 'utf8'))
}
if (platform === 'win32') await cachedBuild({name: `shell-${platform}-${arch}`, inputs: shellInputs,
  outputs: () => [shell + '/' + application], build() {
    generate()
    const configuration = JSON.parse(readFileSync('clients/desktop/package.json', 'utf8')).build
    // A complete explicit configuration is required: Builder merges option
    // arrays into package.json, so an empty override retains its runtime entry.
    mkdirSync(shell, {recursive: true})
    const path = resolve(shell, 'shell.json')
    writeFileSync(path, JSON.stringify({...configuration, directories: {...configuration.directories, output: resolve(shell)},
      extraResources: configuration.extraResources.filter((entry: {from?: string; to?: string}) => entry.from !== 'runtime' || entry.to !== 'runtime')}))
    run(['clients/desktop/node_modules/electron-builder/cli.js', '--projectDir', 'clients/desktop', '--config', path, '--win', `--${arch}`, '--dir', '--publish', 'never'])
  }})
await cachedBuild({name: `package-${platform}-${arch}`,
  inputs: () => (platform === 'win32' ? fingerprint(process.cwd(), [shell + '/' + application, 'scripts/desktop-assemble.ts']) : shellInputs())
    + fingerprint(process.cwd(), ['clients/desktop/runtime', 'scripts/desktop-build.ts', 'scripts/desktop-deploy.ts', 'scripts/macos-package.ts']),
  outputs: () => [directory],
  async build() {
    if (platform === 'win32') {
      await assembleDesktop(shell + '/' + application, 'clients/desktop/runtime', directory)
    } else {
      generate()
      run(['clients/desktop/node_modules/electron-builder/cli.js', '--projectDir', 'clients/desktop', `--${target}`, `--${arch}`, '--dir', '--publish', 'never'])
      if (platform === 'darwin') {
        const revision = execFileSync('git', ['rev-parse', 'HEAD'], {encoding: 'utf8'}).trim()
        console.log(JSON.stringify(writeMacPackageReceipt(directory + '/Berry.app', {revision,
          input: fingerprint(process.cwd(), ['clients/desktop', 'clients/shared', 'clients/app', 'scripts/desktop-build.ts',
            'scripts/desktop-runtime.ts', 'scripts/macos-package.ts'], sourceOnly)
            + fingerprint(process.cwd(), ['clients/desktop/runtime', 'clients/app/dist'])})))
      }
    }

  }})
