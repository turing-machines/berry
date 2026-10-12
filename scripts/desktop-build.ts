import {guardWorkload} from './workload.ts'
import { spawnSync } from 'node:child_process'
import { writeDesktopManifest } from './desktop-deploy.ts'
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {cachedBuild, fingerprint, sourceOnly, buildEnvironment} from './build-cache.ts'
import {createRequire, stripTypeScriptTypes} from 'node:module'
import {desktopSources} from '../clients/desktop/sources.ts'
import {dirname, relative} from 'node:path'

await guardWorkload()

const [platform = process.platform, arch = process.arch] = process.argv.slice(2)
const target = { win32: 'win', darwin: 'mac', linux: 'linux' }[platform]
if (!target || !['x64', 'arm64'].includes(arch)) throw new Error('Usage: npm run desktop:build -- <win32|darwin|linux> <x64|arm64>')
const npm = process.env.npm_execpath
if (!npm) throw new Error('Use npm run desktop:build')
function run(args: string[]) {
  const result = spawnSync(process.execPath, args, { stdio: 'inherit', timeout: 600000,
    env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: 'false' } })
  if (result.status !== 0) throw new Error(`Desktop build failed (${result.status})`)
}
run([npm, 'run', 'client:build'])
run([npm, 'run', 'desktop:runtime', '--', platform, arch])
await cachedBuild({name: `package-${platform}-${arch}`,
  inputs: () => fingerprint(process.cwd(), ['clients/desktop', 'clients/shared', 'scripts/desktop-build.ts', 'scripts/desktop-deploy.ts'], sourceOnly)
    + fingerprint(process.cwd(), [...Object.values(desktopSources), createRequire(import.meta.url).resolve('@berry/cloud-client/machines')])
    + fingerprint(process.cwd(), ['clients/desktop/runtime', 'clients/app/dist', 'clients/app/assets/icon.png',
      'clients/desktop/node_modules/.package-lock.json']) + buildEnvironment(),
  outputs: () => [platform === 'win32' ? `clients/desktop/release/win${arch === 'x64' ? '' : '-' + arch}-unpacked` : 'clients/desktop/release'],
  build() {
    mkdirSync('clients/desktop/generated', {recursive: true})
    for (const [name, source] of Object.entries(desktopSources)) {
      let code = stripTypeScriptTypes(readFileSync(source, 'utf8')).replaceAll("'@berry/cloud-client/machines'", "'./cloud-machines.mjs'")
      for (const [dependency, path] of Object.entries(desktopSources)) {
        let specifier = relative(dirname(source), path).replaceAll('\\', '/')
        if (!specifier.startsWith('.')) specifier = './' + specifier
        code = code.replaceAll(`'${specifier}'`, `'./${dependency}'`)
      }
      writeFileSync(`clients/desktop/generated/${name}`, code)
    }
    writeFileSync('clients/desktop/generated/cloud-machines.mjs', readFileSync(createRequire(import.meta.url).resolve('@berry/cloud-client/machines'), 'utf8'))
    run(['clients/desktop/node_modules/electron-builder/cli.js', '--projectDir', 'clients/desktop', `--${target}`, `--${arch}`, '--dir'])
    if (platform === 'win32') {
      const directory = `clients/desktop/release/win${arch === 'x64' ? '' : '-' + arch}-unpacked`
      writeFileSync(`${directory}/.berry-desktop-capabilities.json`, JSON.stringify({isolatedProfiles: true}))
      writeDesktopManifest(directory)
    }

  }})
