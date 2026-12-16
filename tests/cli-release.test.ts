import assert from 'node:assert/strict'
import {test} from 'node:test'
import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {scan} from '../adapters/distribution/package.ts'
import {targetPlatform, type Target} from '../adapters/distribution/release.ts'
import {publish} from '../adapters/distribution/publish.ts'
import {RepositoryTransport} from '../adapters/distribution/transport.ts'
import {qualifiedCLI} from '../scripts/cli-release.ts'

test('one CLI release requires matching native receipts and unchanged files for every input', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-cli-release-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const metadata = {id: 'cli', version: '1', build: 7, revision: 'a'.repeat(40)}
  const targets: Target[] = ['linux-x64', 'win32-x64']
  const inputs = await Promise.all(targets.map(async target => {
    const output = join(directory, target), root = join(output, target, 'files')
    await mkdir(root, {recursive: true})
    await writeFile(join(root, 'payload'), target)
    const {identity} = await scan(root, targetPlatform(target))
    await writeFile(join(output, 'release.json'), JSON.stringify({...metadata, targets: [target]}))
    await writeFile(join(output, 'qualified.json'), JSON.stringify({revision: metadata.revision, host: target, packages: {[target]: identity}}))
    return {output, artifact: {target, root, identity}}
  }))
  const outputs = inputs.map(input => input.output)
  const release = await qualifiedCLI(outputs)
  assert.deepEqual(release, {metadata, packages: inputs.map(input => input.artifact)})
  await assert.rejects(qualifiedCLI([...outputs, join(directory, 'missing')]), {code: 'ENOENT'})
  const windows = outputs[1]!
  await writeFile(join(windows, 'release.json'), JSON.stringify({...metadata, build: 8, targets: ['win32-x64']}))
  await assert.rejects(qualifiedCLI(outputs), /different releases/)
  await writeFile(join(windows, 'win32-x64/files/payload'), 'changed')
  const destination = new RepositoryTransport('https://repository.example', undefined, async () => {
    throw new Error('Unqualified bytes reached publication')
  })
  await assert.rejects(publish(destination, {...metadata, catalog: {kind: 'cli', name: 'Berry', description: 'CLI', publisher: 'Berry'}}, release.packages), /changed after qualification/)
})
