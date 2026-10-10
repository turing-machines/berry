import {guardWorkload} from './workload.ts'
import { spawnSync } from 'node:child_process'
import { writeDesktopManifest } from './desktop-deploy.ts'
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {createRequire, stripTypeScriptTypes} from 'node:module'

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
mkdirSync('clients/desktop/generated', {recursive: true})
writeFileSync('clients/desktop/generated/credentials.mjs', stripTypeScriptTypes(readFileSync('composition/credential-environment.ts', 'utf8')))
writeFileSync('clients/desktop/generated/deployment.mjs', stripTypeScriptTypes(readFileSync('clients/desktop/deployment.ts', 'utf8')))
for (const name of ['destination', 'connection']) writeFileSync(`clients/desktop/generated/${name}.mjs`,
  stripTypeScriptTypes(readFileSync(`clients/shared/${name}.ts`, 'utf8')).replaceAll("'@berry/cloud-client/machines'", "'./cloud-machines.mjs'"))
writeFileSync('clients/desktop/generated/cloud-machines.mjs', readFileSync(createRequire(import.meta.url).resolve('@berry/cloud-client/machines'), 'utf8'))
run(['clients/desktop/node_modules/electron-builder/cli.js', '--projectDir', 'clients/desktop', `--${target}`, `--${arch}`, '--dir'])
if (platform === 'win32') {
  const directory = `clients/desktop/release/win${arch === 'x64' ? '' : '-' + arch}-unpacked`
  writeFileSync(`${directory}/.berry-desktop-capabilities.json`, JSON.stringify({isolatedProfiles: true}))
  writeDesktopManifest(directory)
}
