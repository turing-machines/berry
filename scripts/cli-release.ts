import {readFile} from 'node:fs/promises'
import assert from 'node:assert/strict'
import {join, resolve} from 'node:path'
import {publish} from '../adapters/distribution/publish.ts'
import {identityPattern, readTarget, type Target} from '../adapters/distribution/release.ts'
import {guardWorkload} from './workload.ts'
import {readRepositorySource} from '../adapters/distribution/feed.ts'
import {requireReleaseAncestor, requireReleaseJob} from './release-source.ts'
import {releasePublisher, repositorySource} from './release-transport.ts'

// Qualification runs on the target OS. Recheck the same files after transport
// before committing the release for every requested target in one transaction.
async function nativeCLI(output: string) {
  const {targets, ...metadata} = JSON.parse(await readFile(join(output, 'release.json'), 'utf8')) as
    {targets: Target[]; id: string; version: string; build: number; revision: string}
  const qualified = JSON.parse(await readFile(join(output, 'qualified.json'), 'utf8')) as
    {revision: string; host: Target; packages: Partial<Record<Target, string>>}
  const target = readTarget(targets[0])
  if (targets.length !== 1 || qualified.host !== target || qualified.revision !== metadata.revision)
    throw new Error('CLI qualification must match the native target and source')
  const root = resolve(output, target, 'files')
  const identity = qualified.packages[target]
  if (!identity || !identityPattern.test(identity)) throw new Error('CLI qualification requires a native package identity')
  return {metadata, artifact: {target, root, identity}}
}

export async function qualifiedCLI(outputs: readonly string[]) {
  const inputs = await Promise.all(outputs.map(nativeCLI))
  const metadata = inputs[0]?.metadata
  if (!metadata) throw new Error('A CLI release requires qualified native packages')
  if (inputs.some(({metadata: item}) => item.revision !== metadata.revision || item.build !== metadata.build
    || item.id !== metadata.id || item.version !== metadata.version))
    throw new Error('Native CLI packages belong to different releases')
  return {metadata, packages: inputs.map(input => input.artifact)}
}

if (import.meta.main) {
  await guardWorkload()
  const [channel, ...outputs] = process.argv.slice(2)
  if (channel !== 'development' && channel !== 'stage') throw new Error('Usage: npm run cli:release -- development|stage NATIVE_OUTPUT...')
  const {metadata, packages} = await qualifiedCLI(outputs)
  const destination = repositorySource(channel)
  if (channel === 'development' && ['127.0.0.1', '[::1]'].includes(new URL(destination.origin).hostname))
    requireReleaseAncestor(metadata)
  else requireReleaseJob(metadata.revision)
  for (const {root} of packages)
    assert.deepEqual(await readRepositorySource(join(root, 'runtime/repository.json')), destination, 'CLI installer must select its publication repository')
  console.log(JSON.stringify(await publish(await releasePublisher(channel),
    {...metadata, catalog: {kind: 'cli', name: 'Berry', description: 'Create, deploy and run agents on Berry.', publisher: 'Berry'}}, packages)))
}
