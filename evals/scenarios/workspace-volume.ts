import assert from 'node:assert/strict'
import {join} from 'node:path'
import {readFile} from 'node:fs/promises'
import {scenario} from '../scenario.ts'
import {ProcessDriver} from '../drivers/process.ts'
import {DockerClient} from '../../adapters/docker/client.ts'

export function workspaceVolumeImage(image: unknown): string {
  assert.ok(typeof image === 'string' && /^sha256:[a-f0-9]{64}$/.test(image),
    'Provide the image ID of an installed Linux image with Node, Python, util-linux and e2fsprogs')
  return image
}

export default scenario({id: 'workspace-volume', version: '1', boundary: 'contract', modelMode: 'none', resources: ['docker'], timeoutMs: 240000, evidenceBytes: 16777216,
  description: 'The existing ext4 infrastructure witness runs inside a disposable privileged, networkless container with read-only source: aggregate capacity, independent writers, failed publication, remount, substitution, empty mountpoint retirement and release refusal while original block or namespace file references retain the disk.',
  async run(context) {
    const image = workspaceVolumeImage(context.input.image)
    const cid = join(context.directory, 'container-id')
    assert.ok(process.env.DOCKER_HOST, 'The evaluator must supply the prepared Docker endpoint')
    const docker = new DockerClient({PATH: process.env.PATH ?? '', DOCKER_HOST: process.env.DOCKER_HOST})
    context.defer('container', async () => {
      const id = (await readFile(cid, 'utf8').catch(error => {if (error.code !== 'ENOENT') throw error}))?.trim()
      if (id) {assert.match(id, /^[a-f0-9]{64}$/); await docker.remove(id)}
    })
    const child = await ProcessDriver.start(context, 'volume', 'docker', ['run', '--rm', '--pull=never', '--cidfile', cid, '--privileged', '--user', '0:0', '--network=none', '--memory=256m', '--cpus=1',
      '--mount', `type=bind,source=${process.cwd()},target=/source,readonly`, '--workdir', '/source', '--env', 'BERRY_VOLUME_CHILD=1', '--entrypoint', 'timeout', image,
      '180', 'node', '--test', '--test-concurrency=1', '--test-reporter=tap', 'tests/workspace-disk.test.ts'])
    const result = await child.wait(context.signal)
    assert.equal(result.code, 0)
    await context.evidence.json('acceptance', {passed: true, image, result})
  },
  graders: [{id: 'aggregate-volume-enforcement', version: '1', required: true, async assess(evidence) {
    const text = await evidence.text('volume/stdout')
    const passed = /^ok \d+ - ext4 capacity is shared[^#\n]*$/m.test(text)
      && /^ok \d+ - held opener refuses volume release[^#\n]*$/m.test(text)
      && /^ok \d+ - held namespace refuses volume release[^#\n]*$/m.test(text)
      && /^ok \d+ - retiring an empty mountpoint releases an idle copied namespace[^#\n]*$/m.test(text) && /# fail 0\b/.test(text)
    return {status: passed ? 'pass' : 'fail', explanation: 'The exact ext4 witness must execute successfully; a skipped inner test or process failure cannot pass. The filesystem exists only inside its owned disposable container.', evidence: ['acceptance', 'volume/stdout', 'volume/exit']}
  }}],
})
