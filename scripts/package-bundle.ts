import {mkdir, readFile, writeFile} from 'node:fs/promises'
import {dirname, join, resolve} from 'node:path'
import {parseArgs} from 'node:util'
import {distributionArtifact, prepareDistribution} from '../adapters/distribution/native.ts'
import {packageTarget} from '../adapters/distribution/release.ts'
import {directoryName} from '../utils/directory-name.ts'
import {guardWorkload} from './workload.ts'
import {packageRelease} from './package-release.ts'

// Vendor recipes prepare packages; package-release publishes them through
// the same store and transfer contract as every other optional program.
await guardWorkload()
const {positionals, values} = parseArgs({allowPositionals: true, options: {
  platform: {type: 'string'}, arch: {type: 'string'}, cache: {type: 'string'},
}})
if (positionals.length !== 2)
  throw new Error('Usage: package-bundle.ts <package> <new-output> [--platform platform] [--arch arch] [--cache path]')
const [id, destination] = positionals as [string, string]
directoryName(id)
const manifest = JSON.parse(await readFile(new URL('./distributions/' + id + '.json', import.meta.url), 'utf8'))
const platform = values.platform ?? process.platform, arch = values.arch ?? process.arch
const target = packageTarget(platform, arch), artifact = distributionArtifact(manifest, platform, arch)
const output = resolve(destination), bundle = join(output, 'bundle')
const metadata = packageRelease(id, '1', manifest.catalog)
await mkdir(dirname(output), {recursive: true})
await mkdir(output)
await prepareDistribution(manifest, platform, arch, bundle, resolve(values.cache ?? join(dirname(output), 'package-downloads')),
  {signal: AbortSignal.timeout(30 * 60 * 1000)})
await writeFile(join(output, 'release.json'), JSON.stringify({...metadata,
  packages: [{target, root: 'bundle', command: artifact.command, compatibility: metadata.id + '@' + metadata.version}]}) + '\n')
console.log(JSON.stringify({output, bundle, command: artifact.command}))
