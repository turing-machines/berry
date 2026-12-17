import {spawn, execFileSync} from 'node:child_process'
import {cp, mkdir} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import {guardWorkload, workloadWorkers} from '../scripts/workload.ts'
import {generateDocumentation, publicAssets, documentationTheme, runtimeSkillFile} from './generate.ts'
import {publicationOrigins} from '../deploy/public/environment.ts'
import {parseArgs} from 'node:util'
import {cachedBuild, hash} from '../scripts/build-cache.ts'
import {fingerprint} from '../scripts/file-fingerprint.ts'
import {sourceDependencies} from '../scripts/test-selection.ts'
import {publicCheckoutFiles} from '../scripts/source-files.ts'
import {sdkSources} from '../scripts/public-package.ts'
import {build as bundle} from 'esbuild'

await guardWorkload()
const directory = fileURLToPath(new URL('./', import.meta.url))
const root = fileURLToPath(new URL('../', import.meta.url))
const mode = process.argv[2] ?? 'build'
if (!['dev', 'build'].includes(mode)) throw new Error('Usage: node docs/build.ts [dev|build]')
const {values} = parseArgs({args: process.argv.slice(3), strict: false,
  options: {hostname: {type: 'string', short: 'H'}, port: {type: 'string', short: 'p'}}})
const port = String(values.port ?? process.env.PORT ?? '3000')
const host = String(values.hostname ?? 'localhost')
const localHost = ['0.0.0.0', '::', '[::]'].includes(host) ? 'localhost' : host === '::1' ? '[::1]' : host
const origins = publicationOrigins(process.env, new URL('http://' + localHost + ':' + port).origin)
const build = async () => {
  const assets = await generateDocumentation(directory, origins, publicCheckoutFiles(root))
  // Pin the advertised preview port so Next cannot silently move its listener.
  const args = [...process.argv.slice(3), ...mode === 'dev' && values.port === undefined ? ['--port', port] : []]
  const child = spawn(process.execPath, [join(directory, 'node_modules/next/dist/bin/next'), mode, ...args], {
    cwd: directory, stdio: 'inherit', timeout: mode === 'build' ? 20 * 60_000 : 0, killSignal: 'SIGKILL',
    env: {...process.env, NEXT_TELEMETRY_DISABLED: '1', BERRY_WORKLOAD_WORKERS: String(workloadWorkers())},
  })
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => child.kill(signal))
  const result = await new Promise<number>((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', code => resolve(code ?? 1))
  })
  if (result !== 0) throw new Error('Documentation ' + mode + ' failed with exit code ' + result)
  if (mode === 'build') {
    // Next's standalone server and its exact assets form one deployable unit.
    await mkdir(join(directory, '.next/standalone/.next'), {recursive: true})
    await cp(join(directory, '.next/static'), join(directory, '.next/standalone/.next/static'), {recursive: true})
    // A previous preview can leave unrelated files in public. Publish only
    // tracked assets and the outputs of this generation.
    for (const asset of assets) await cp(join(directory, 'public', asset), join(directory, '.next/standalone/public', asset), {recursive: true})
    await cp(join(directory, 'serve.mjs'), join(directory, '.next/standalone/start.mjs'))
    await bundle({entryPoints: [join(directory, 'verify.ts')], outfile: join(directory, '.next/standalone/verify.mjs'),
      bundle: true, platform: 'node', format: 'esm', target: 'node24',
      banner: {js: "import {createRequire} from 'node:module'; const require = createRequire(import.meta.url)"}})
  }
}
if (mode === 'dev') await build()
else {
  const source = execFileSync('git', ['rev-parse', 'HEAD'], {cwd: root, encoding: 'utf8'}).trim()
  const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', 'docs', 'sdk/python'], {cwd: root, encoding: 'utf8'}).trim().split('\n').filter(Boolean)
  const inputs = [...files, ...Object.keys(publicAssets), documentationTheme, 'packages/authoring/patterns', 'examples/echo', '.agents/' + runtimeSkillFile, 'LICENSE', 'package.json', 'package-lock.json', 'tsconfig.json', 'mise.lock', 'mise.toml',
    ...await sourceDependencies(root, ['docs/generate.ts', 'docs/verify.ts', 'scripts/public-package.ts', ...sdkSources])]
  await cachedBuild({name: 'documentation', root,
    inputs: digest => hash(source + (process.env.BERRY_DOCS_PUBLIC_REVISION ?? '') + JSON.stringify(origins) + fingerprint(root, inputs, undefined, digest)),
    outputs: () => ['docs/.next/standalone'], build})
}
