import assert from 'node:assert/strict'
import {readFile, realpath} from 'node:fs/promises'
import {isAbsolute, join} from 'node:path'
import {packageTarget, type Target} from '../adapters/distribution/release.ts'

export async function cliArtifact(output: unknown) {
  assert.ok(typeof output === 'string' && isAbsolute(output), 'Supply the absolute cli:build output directory in input.artifact')
  const directory = await realpath(output), target = packageTarget(process.platform, process.arch)
  const manifest = join(directory, 'release.json'), files = join(directory, target, 'files')
  // Only the public bootstrap and its inputs are visible in the isolated trial.
  const read = [manifest, ...[process.platform === 'win32' ? 'install.ps1' : 'install.sh', 'berry.tar.gz', 'berry.tar.gz.sha256'].map(name => join(files, name))]
  for (const path of read) assert.equal(await realpath(path), path, 'CLI archive files must belong to the selected build')
  const release = JSON.parse(await readFile(manifest, 'utf8')) as {id: string; revision: string; build: number; targets: Target[]}
  assert.ok(release.id === 'cli' && release.targets.includes(target) && Number.isSafeInteger(release.build), 'Missing CLI build for ' + target)
  const archive = (await readFile(join(files, 'berry.tar.gz.sha256'), 'utf8')).trim()
  assert.match(archive, /^[a-f0-9]{64}$/)
  return {directory, target, files, release, archive, read}
}
