import {spawnSync} from 'node:child_process'
import {realpathSync} from 'node:fs'
import {resolve} from 'node:path'
import {cachedBuild, fingerprint, sourceOnly, buildEnvironment} from './build-cache.ts'
import {guardWorkload} from './workload.ts'

await guardWorkload()
const npm = process.env.npm_execpath
if (!npm) throw new Error('Use npm run client:build')
function run(args: string[], cwd = process.cwd()) {
  const result = spawnSync(process.execPath, args, {cwd, stdio: 'inherit', timeout: 600000})
  if (result.status !== 0) throw new Error('Client build failed: ' + result.status)
}
run([npm, 'run', 'ui:build'])
await cachedBuild({name: 'renderer',
  inputs: () => fingerprint(process.cwd(), ['clients/app', 'clients/shared', 'machine', 'server', 'utils', 'adapters/log', 'adapters/webrtc',
    'package.json', 'package-lock.json', 'scripts/client-build.ts',
    'clients/app/node_modules/.package-lock.json'], path => !path.endsWith('/node_modules/.package-lock.json') && sourceOnly(path))
    + fingerprint(process.cwd(), ['clients/app/src/generated', 'adapters/json-render/dist'])
    + fingerprint(realpathSync('node_modules/@berry/cloud-client'), ['.']) + buildEnvironment(),
  outputs: () => ['clients/app/dist'],
  build: () => run([resolve('clients/app/node_modules/expo/bin/cli'), 'export', '--platform', 'web', '--max-workers', '2'], resolve('clients/app'))})
